import { describe, expect, test } from "bun:test";
import { Linter } from "eslint";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import testApiRules from "../../../config/test-api-rules.mjs";
import { root, ruleHits, ruleOn } from "../../support/template-lint.ts";

const testFile = "tests/template/doctor/doctor.test.ts";
const wrapperFile = "tests/support/quiet-test-output.ts";
const ownerFile = "tests/support/bounded-wait.ts";
const onlyRule = "repository/tests-no-only";
const raceRule = "repository/tests-use-bounded-wait";
const onlyRepair = "Repair: delete .only before committing.";
const raceRepair =
  "Repair: wait through boundedWait(events, { limitMilliseconds, what }) from tests/support/bounded-wait.ts";

const lines = async (rule: string, file: string, code: readonly string[]) =>
  (await ruleHits(rule, file, code.join("\n"))).map(({ line }) => line);

const accessForms: readonly (readonly [
  string,
  (base: string, key: string) => readonly string[],
])[] = [
  ["member", (base, key) => [`${base}.${key};`]],
  ["string key", (base, key) => [`${base}["${key}"];`]],
  ["template key", (base, key) => [`${base}[\`${key}\`];`]],
  ["alias", (base, key) => [`const api = ${base};`, `api.${key};`]],
  ["destructuring", (base, key) => [`const { ${key}: picked } = ${base};`]],
  ["optional member", (base, key) => [`${base}?.${key};`]],
];

describe("tests-no-only", () => {
  const imports = [
    'import { describe, it, test } from "bun:test";',
    'import * as bun from "bun:test";',
    'import { test as check } from "bun:test";',
  ];
  const bases = ["test", "it", "describe", "check", "bun.test", "bun.describe"];
  const formCases = bases.flatMap((base) =>
    accessForms.map(([form, write]) => ({ base, form, write })),
  );

  test.each(formCases)(
    "refuses .only read from $base by $form and admits .skip read the same way",
    async ({ base, write }) => {
      const refused = [...imports, ...write(base, "only")];
      const found = await ruleHits(onlyRule, testFile, refused.join("\n"));
      expect(found.map(({ line }) => line)).toEqual([refused.length]);
      expect(
        found.filter(({ message }) => !message.endsWith(onlyRepair)),
      ).toEqual([]);
      expect(
        await lines(onlyRule, testFile, [...imports, ...write(base, "skip")]),
      ).toEqual([]);
    },
  );

  test("refuses each committed .only in a test file once, at the read of .only", async () => {
    expect(
      await lines(onlyRule, testFile, [
        ...imports,
        `${"test"}.${"only"}("a", () => {});`,
        `${"it"}.${"only"}("a", () => {});`,
        `${"describe"}.${"only"}("a", () => {});`,
        "const { only } = test;",
        `${"test"}.${"only"}.each([1])("a %d", () => {});`,
        'only("a", () => {});',
      ]),
    ).toEqual([4, 5, 6, 7, 8]);
  });

  test("admits a reasoned skip, an each table and an only that is not the test API's", async () => {
    expect(
      await lines(onlyRule, testFile, [
        'import { test } from "bun:test";',
        `${"test"}.${"skip"}("waits for the fixture that #428 adds", () => {});`,
        'test.each([1])("a %d", () => {});',
        "const options = { only: true };",
        "export const chosen = options.only;",
        "const { only } = options;",
        "export const picked = only;",
        'import { test as helperTest } from "./helpers.ts";',
        "export const helperOnly = helperTest.only;",
      ]),
    ).toEqual([]);
  });

  test("admits the template's test API wrapper as it is", async () => {
    const wrapper = readFileSync(resolve(root, wrapperFile), "utf8");
    expect(await ruleHits(onlyRule, wrapperFile, wrapper)).toEqual([]);
  });
});

describe("tests-use-bounded-wait", () => {
  const promiseBases = ["Promise", "globalThis.Promise", "global.Promise"];
  const formCases = promiseBases.flatMap((base) =>
    accessForms.map(([form, write]) => ({ base, form, write })),
  );

  test.each(formCases)(
    "refuses race read from $base by $form and admits all read the same way",
    async ({ base, write }) => {
      const refused = write(base, "race");
      const found = await ruleHits(raceRule, testFile, refused.join("\n"));
      expect(found.map(({ line }) => line)).toEqual([refused.length]);
      expect(
        found.filter(({ message }) => !message.includes(raceRepair)),
      ).toEqual([]);
      expect(await lines(raceRule, testFile, write(base, "all"))).toEqual([]);
    },
  );

  test("refuses a race bound to Promise and a race through a renamed Promise", async () => {
    expect(
      await lines(raceRule, testFile, [
        "declare const work: Promise<number>;",
        "export const race = Promise.race.bind(Promise);",
        "const Waits = Promise;",
        "await Waits.race([work]);",
        "await Promise.race([work]);",
      ]),
    ).toEqual([2, 4, 5]);
  });

  test("admits a race that is not Promise's", async () => {
    expect(
      await lines(raceRule, testFile, [
        "const runner = { race: (items: number[]) => items[0] };",
        "export const first = runner.race([1]);",
        "const { race } = runner;",
        "export const again = race([2]);",
        'import { Promise as Waits } from "./helpers.ts";',
        "export const imported = Waits.race;",
        "export const otherGlobal = Runner.race;",
      ]),
    ).toEqual([]);
  });

  test("admits a race read through a locally declared global", async () => {
    expect(
      await lines(raceRule, testFile, [
        "const global = { Promise: { race: (items: number[]) => items[0] } };",
        "export const first = global.Promise.race([1]);",
      ]),
    ).toEqual([]);
  });

  test("admits Promise.race inside the bounded-wait owner", async () => {
    const owner = readFileSync(resolve(root, ownerFile), "utf8");
    expect(owner).toContain("Promise.race(");
    expect(await ruleHits(raceRule, ownerFile, owner)).toEqual([]);
  });

  test("admits Promise.race inside the Test run report module, which scripts/test-run.ts imports and which may not import the bounded-wait owner", async () => {
    const reportFile = "tests/support/test-run-report.ts";
    const report = readFileSync(resolve(root, reportFile), "utf8");
    expect(report).toContain("Promise.race(");
    expect(await ruleHits(raceRule, reportFile, report)).toEqual([]);
  });

  test("refuses Promise.race in a support file that is not the bounded-wait owner", async () => {
    const found = await ruleHits(
      raceRule,
      "tests/support/process.ts",
      "await Promise.race([work]);",
    );
    expect(found.map(({ line }) => line)).toEqual([1]);
  });

  const raceAt = (file: string) =>
    new Linter({ cwd: "/repository" })
      .verify(
        "await Promise.race([work]);",
        [
          {
            files: ["**/*.ts"],
            plugins: { repository: testApiRules },
            rules: { [raceRule]: "error" },
          },
        ],
        { filename: `/repository/${file}` },
      )
      .map(({ line }) => line);

  test.each([
    "tests/support/bounded-wait.ts",
    "packages/test-support/tests/support/bounded-wait.ts",
  ])("admits Promise.race at the bounded-wait owner path %s", (file) => {
    expect(raceAt(file)).toEqual([]);
  });

  test.each([
    "packages/front-door-package/tests/support/bounded-wait.ts",
    "packages/repository-checks/tests/support/bounded-wait.ts",
    "tests/fixtures/tests/support/bounded-wait.ts",
  ])(
    "refuses Promise.race in %s, a look-alike of the bounded-wait owner path",
    (file) => {
      expect(raceAt(file)).toEqual([1]);
    },
  );

  test("does not judge src", async () => {
    expect(await ruleOn(raceRule, "src/doctor/doctor.ts")).toBe(false);
    expect(await ruleOn(raceRule, testFile)).toBe(true);
  });
});

test("every test API rule has its cases", () => {
  expect(Object.keys(testApiRules.rules).toSorted()).toEqual([
    "tests-no-only",
    "tests-use-bounded-wait",
  ]);
});
