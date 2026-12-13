import { describe, expect, test } from "bun:test";
import {
  appendFileSync,
  cpSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  judgeTestOnlyExports,
  refusalLines,
  type TestOnlyExport,
} from "../../../generated-repository/scripts/check-test-only-exports.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();
const pass = "quality:fallow:test-only-exports";
const repair =
  "Repair: use it from production code, move it into the test, or delete it";

const copied = [
  ".fallowrc.json",
  "package.json",
  "tsconfig.json",
  "tsconfig.base.json",
  "bunfig.toml",
  "src",
  "scripts",
  "config",
  "tests/support",
  "generated-repository/scripts",
  "recorded-hits",
];

function templateCopy(): string {
  const copy = join(folder("test-only-exports-"), "template");
  for (const path of copied)
    cpSync(join(repository, path), join(copy, path), { recursive: true });
  symlinkSync(join(repository, "node_modules"), join(copy, "node_modules"));
  return copy;
}

const plantedModule = "src/shared/planted-probe.ts";
const productionUse = `\nimport { plantedUsedByProduction } from "./shared/planted-probe.ts";\nvoid plantedUsedByProduction;\n`;

function plant(
  copy: string,
  exports: readonly string[],
  unused: readonly string[] = [],
): void {
  write(
    copy,
    plantedModule,
    [...exports, ...unused]
      .map((name) => `export function ${name}(): number {\n  return 1;\n}\n`)
      .join("\n"),
  );
  appendFileSync(join(copy, "src/front-door-commands.ts"), productionUse);
  write(
    copy,
    "tests/planted-probe.test.ts",
    `import { expect, test } from "bun:test";\nimport { ${exports.join(", ")} } from "../${plantedModule}";\n\ntest("planted", () => {\n${exports.map((name) => `  expect(${name}()).toBe(1);`).join("\n")}\n});\n`,
  );
}

async function runPass(copy: string) {
  return await spawnBounded([process.execPath, "run", "--silent", pass], {
    cwd: copy,
    boundMilliseconds: 60_000,
  });
}

describe("the production-mode Fallow pass", () => {
  test("check:static runs the pass in the template and in a generated repository", () => {
    for (const manifest of [
      "package.json",
      "generated-repository/settings/package.json",
    ]) {
      const scripts = (
        JSON.parse(readFileSync(join(repository, manifest), "utf8")) as {
          scripts: Record<string, string>;
        }
      ).scripts;
      expect(scripts["check:static"], manifest).toContain(
        `bun run --silent ${pass} &&`,
      );
      expect(scripts["quality:fallow:record-hits"], manifest).toContain(
        "check-test-only-exports.ts --record",
      );
    }
  });

  test(
    "a planted export that only a test reaches is refused by name and file, and one production code also uses passes",
    async () => {
      const copy = templateCopy();
      plant(
        copy,
        ["plantedOnlyByTests", "plantedUsedByProduction"],
        ["plantedUnused"],
      );
      const run = await runPass(copy);
      expect(run.exit, run.stderr).toBe(1);
      expect(run.stderr.trimEnd().split("\n")).toEqual(
        ["plantedOnlyByTests", "plantedUnused"].map(
          (name) =>
            `${pass}: export ${name} in ${plantedModule}: no production code reaches it. ${repair}, then run bun run ${pass} again.`,
        ),
      );
    },
    processWatchdog(1, 1),
  );

  test(
    "positive control: an export that production code and a test both use passes",
    async () => {
      const copy = templateCopy();
      plant(copy, ["plantedUsedByProduction"]);
      const run = await runPass(copy);
      expect(run.stderr).toBe("");
      expect(run.exit).toBe(0);
    },
    processWatchdog(1, 1),
  );
});

describe("the source folder the pass judges", () => {
  test(
    "a .template.json layout that names no Front door package is refused with a Repair, before Fallow runs",
    async () => {
      const copy = templateCopy();
      write(
        copy,
        ".template.json",
        `${JSON.stringify({ layout: { kind: "workspace", frontDoorPackage: "packages/test-support" } })}\n`,
      );
      const run = await runPass(copy);
      expect({ exit: run.exit, stderr: run.stderr }).toEqual({
        exit: 2,
        stderr: `${pass}: .template.json has a layout that names no Front door package, so the pass cannot tell which src/ folder to judge. Repair: restore the layout Bootstrap wrote, {"kind": "workspace", "frontDoorPackage": "packages/NAME"}, or remove the layout field for one package, then run bun run ${pass} again.\n`,
      });
    },
    processWatchdog(1, 1),
  );

  test(
    "a Front door package whose src/ folder is missing is refused with a Repair, not judged as having no findings",
    async () => {
      const copy = templateCopy();
      write(
        copy,
        ".template.json",
        `${JSON.stringify({ layout: { kind: "workspace", frontDoorPackage: "packages/absent" } })}\n`,
      );
      const run = await runPass(copy);
      expect({ exit: run.exit, stderr: run.stderr }).toEqual({
        exit: 2,
        stderr: `${pass}: .template.json names Front door package packages/absent, but packages/absent/src/ does not exist, so the pass would judge nothing. Repair: restore packages/absent/src/, or set the layout's frontDoorPackage to the package that holds the front door's source, then run bun run ${pass} again.\n`,
      });
    },
    processWatchdog(1, 1),
  );
});

describe("a one-package repository whose src/ folder is missing", () => {
  test.each([
    ["no .template.json", undefined],
    ["a .template.json with no layout", { templateRevision: "abc" }],
  ])(
    "with %s, the pass and --record refuse with a Repair, and the list is not rewritten",
    async (_case, record) => {
      const copy = templateCopy();
      rmSync(join(copy, "src"), { recursive: true });
      if (record !== undefined)
        write(copy, ".template.json", `${JSON.stringify(record)}\n`);
      const list = join(copy, "recorded-hits/fallow-test-only-exports.json");
      const before = readFileSync(list, "utf8");
      const refusal = `${pass}: src/ does not exist, so the pass would judge nothing. Repair: restore src/, or record the Workspace layout Bootstrap wrote in .template.json, {"kind": "workspace", "frontDoorPackage": "packages/NAME"}, then run bun run ${pass} again.\n`;
      const run = await runPass(copy);
      expect({ exit: run.exit, stderr: run.stderr }).toEqual({
        exit: 2,
        stderr: refusal,
      });
      const recording = await spawnBounded(
        [
          process.execPath,
          "--no-install",
          "generated-repository/scripts/check-test-only-exports.ts",
          "--record",
        ],
        { cwd: copy, boundMilliseconds: 60_000 },
      );
      expect({ exit: recording.exit, stderr: recording.stderr }).toEqual({
        exit: 2,
        stderr: refusal,
      });
      expect(readFileSync(list, "utf8")).toBe(before);
    },
    processWatchdog(2, 1),
  );
});

describe("judging found test-only exports against the recorded hits", () => {
  const at = (path: string, name: string): TestOnlyExport => ({
    path,
    export: name,
  });

  test("a recorded export the pass no longer finds is refused with a Repair", () => {
    const gone = at("src/a.ts", "old");
    expect(refusalLines(judgeTestOnlyExports([], [gone]))).toEqual([
      `${pass}: recorded-hits/fallow-test-only-exports.json records export old in src/a.ts, which Fallow's production pass no longer reports. Repair: remove that entry from recorded-hits/fallow-test-only-exports.json, then run bun run ${pass} again.`,
    ]);
  });

  test("for generated lists, added is found minus recorded and gone is recorded minus found", () => {
    let seed = 432;
    const next = (limit: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % limit;
    };
    const pool = ["src/a.ts", "src/b.ts"].flatMap((path) =>
      ["x", "y", "z"].map((name) => at(path, name)),
    );
    const name = (entry: TestOnlyExport) => `${entry.path}#${entry.export}`;
    for (let round = 0; round < 200; round += 1) {
      const found = pool.filter(() => next(2) === 0);
      const recorded = pool.filter(() => next(2) === 0);
      const foundNames = new Set(found.map(name));
      const recordedNames = new Set(recorded.map(name));
      const judgement = judgeTestOnlyExports(found, recorded);
      expect(judgement.added.map(name)).toEqual(
        [...foundNames].filter((entry) => !recordedNames.has(entry)),
      );
      expect(judgement.gone.map(name)).toEqual(
        [...recordedNames].filter((entry) => !foundNames.has(entry)),
      );
    }
  });
});
