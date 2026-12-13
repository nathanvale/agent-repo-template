import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KERNEL_RECIPE, copiesOf } from "../../../src/shared/recipe.ts";
import { REPOSITORY_CHECK_FILES } from "../../support/recipe-copies.ts";
import { root, syntaxLintRuleHits } from "../../support/template-lint.ts";

const rule = "repository/scripts-are-glue";
const recordedCeiling = 28;
const recordedFile = "glue-recorded.json";

type Hit = { readonly path: string; readonly reason: string };

function recordedHits(): Hit[] {
  const parsed: unknown = JSON.parse(
    readFileSync(join(root, recordedFile), "utf8"),
  );
  const hits: unknown = Reflect.get(Object(parsed), "hits");
  if (!Array.isArray(hits))
    throw new Error(`${recordedFile} holds no hits array.`);
  return hits.map((hit: unknown) => ({
    path: String(Reflect.get(Object(hit), "path")),
    reason: String(Reflect.get(Object(hit), "reason")),
  }));
}

async function glueHits(name: string, code: string): Promise<string[]> {
  return (await syntaxLintRuleHits(rule, `scripts/${name}`, code)).map(
    ({ message }) => message,
  );
}

test("a planted process.exit(1) in scripts/ fails lint with scripts-are-glue and a Repair line", async () => {
  const found = await glueHits("planted-exit.mjs", "process.exit(1);\n");
  expect(found).toHaveLength(1);
  expect(found[0]).toContain("never sets an exit code (process.exit)");
  expect(found[0]).toContain(
    "Repair: move the logic into a front-door command",
  );
});

test("process.exitCode, a throw, a branch, a function and a class in scripts/ each fail lint", async () => {
  for (const code of [
    "process.exitCode = 1;\n",
    'throw new Error("no");\n',
    "if (process.argv.length > 2) globalThis.go = 1;\n",
    "const run = () => 1;\nrun();\n",
    "class Run {}\nnew Run();\n",
    "for (const each of []) globalThis.go = each;\n",
  ])
    expect(await glueHits("planted-logic.mjs", code)).not.toEqual([]);
});

test("a short-circuit branch in scripts/ fails lint as logic", async () => {
  for (const code of [
    'process.argv.length > 2 && console.log("extra");\n',
    'process.argv[2] || console.log("none");\n',
    'process.argv[2] ?? console.log("none");\n',
  ]) {
    const found = await glueHits("planted-short-circuit.mjs", code);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("holds no logic (LogicalExpression)");
  }
});

test("a computed string exit property in scripts/ fails lint like the dot form", async () => {
  for (const [code, member] of [
    ['process["exit"](1);\n', "exit"],
    ['process["exitCode"] = 1;\n', "exitCode"],
    ["process.exitCode = 1;\n", "exitCode"],
  ] as const) {
    const found = await glueHits("planted-computed-exit.mjs", code);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain(`never sets an exit code (process.${member})`);
  }
  expect(await glueHits("planted-argv.mjs", "process.argv;\n")).toEqual([]);
});

const scriptExtensions = ["ts", "mts", "cts", "js", "mjs", "cjs"] as const;

function longGlue(extension: string): string {
  return `${Array.from({ length: 21 }, (_, line) =>
    extension === "cjs"
      ? `require("./glue-${String(line)}.cjs");`
      : `import "./glue-${String(line)}.mjs";`,
  ).join("\n")}\n`;
}

test("a one-line import of the front door passes the rule, and glue longer than 20 lines fails", async () => {
  expect(
    await glueHits("planted-glue.mjs", 'import "../src/cli.ts";\n'),
  ).toEqual([]);
  expect(
    await glueHits("planted-glue.ts", 'import "../src/cli.ts";\n'),
  ).toEqual([]);
  const long = longGlue("mjs");
  for (const name of ["planted-long.mjs", "planted-long.ts"]) {
    const found = await glueHits(name, long);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("at most 20 lines; this file has 21");
  }
});

test("planted .ts logic and exit files and every script extension enforce scripts-are-glue", async () => {
  for (const extension of scriptExtensions) {
    const glueLine =
      extension === "cjs"
        ? 'require("../src/cli.ts");\n'
        : 'import "../src/cli.ts";\n';
    expect(await glueHits(`planted-glue.${extension}`, glueLine)).toEqual([]);
    const lengthHits = await glueHits(
      `planted-long.${extension}`,
      longGlue(extension),
    );
    expect(lengthHits).toHaveLength(1);
    expect(lengthHits[0]).toContain("at most 20 lines; this file has 21");

    const exitHits = await glueHits(
      `planted-exit.${extension}`,
      "process.exit(1);\n",
    );
    expect(exitHits).toHaveLength(1);
    expect(exitHits[0]).toContain("never sets an exit code (process.exit)");

    const logicHits = await glueHits(
      `planted-logic.${extension}`,
      "if (process.argv.length > 2) globalThis.go = 1;\n",
    );
    expect(logicHits).toHaveLength(1);
    expect(logicHits[0]).toContain("holds no logic (IfStatement)");
  }

  const typedLogic = await glueHits(
    "planted-typed-logic.ts",
    "const run = (value: number): number => value;\nrun(1);\n",
  );
  expect(typedLogic).toHaveLength(1);
  expect(typedLogic[0]).toContain("holds no logic (ArrowFunctionExpression)");
});

async function glueError(name: string, code: string): Promise<string> {
  try {
    await glueHits(name, code);
  } catch (caught: unknown) {
    return caught instanceof Error ? caught.message : String(caught);
  }
  throw new Error(
    `Expected scripts/${name} to fail parsing. Repair: pass unparseable source or fix fatal parse detection in syntaxLintRuleHits.`,
  );
}

test("unparseable script sources fail with the path and parse message instead of passing vacuously", async () => {
  const invalidSources = [
    "const = ;\n",
    "import { from './cli.ts';\n",
    "if (\n",
  ];
  for (const extension of scriptExtensions) {
    for (const [index, code] of invalidSources.entries()) {
      const name = `planted-broken-${String(index)}.${extension}`;
      const message = await glueError(name, code);
      expect(message).toContain(`scripts/${name}`);
      expect(message).toContain("Parsing error:");
      expect(message).toContain("Repair:");
    }
  }
});

test("a recorded script is not judged, and the same code under another name is", async () => {
  expect(await glueHits("test-run.ts", "process.exit(1);\n")).toEqual([]);
  expect(await glueHits("test-run-copy.mjs", "process.exit(1);\n")).not.toEqual(
    [],
  );
});

test("each recorded exception names a script that exists and gives a reason", () => {
  const hits = recordedHits();
  expect(hits.length).toBeGreaterThan(0);
  expect(
    hits.flatMap(({ path, reason }) => [
      ...(existsSync(join(root, path))
        ? []
        : [
            `${path} no longer exists. Repair: remove its entry from ${recordedFile}.`,
          ]),
      ...(reason.trim() === ""
        ? [`${path} has no reason. Repair: write why the script is exempt.`]
        : []),
    ]),
  ).toEqual([]);
});

test("every script Bootstrap copies is recorded as an exception", () => {
  const recorded = new Set(recordedHits().map(({ path }) => path));
  const copied = copiesOf(KERNEL_RECIPE)
    .filter(({ from }) => from === "scripts")
    .flatMap(({ only }) => only ?? []);
  expect(copied).toEqual(["test-run.ts", ...REPOSITORY_CHECK_FILES]);
  expect(copied.filter((name) => !recorded.has(`scripts/${name}`))).toEqual([]);
});

test("the recorded exception holds no more entries than the 28 scripts left after moving the template's own scripts", () => {
  expect(recordedHits().length).toBeLessThanOrEqual(recordedCeiling);
});
