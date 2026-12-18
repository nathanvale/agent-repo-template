import { expect, test } from "bun:test";
import { join } from "node:path";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import entryRules from "../../../config/entry-rules.mjs";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const repairRule = "repository/repair-through-refusal-line";
const entryRule = "repository/entry-names-repair";
const handWritten = 'export const message = "Failed. Repair: rerun it.";\n';
const entryPoint = [
  'import { runEntry } from "../shared/refusal-line.ts";',
  "",
  "function main(): number {",
  "  return 0;",
  "}",
  "",
  "if (import.meta.main)",
  '  await runEntry({ check: "probe", repair: "rerun it" }, main);',
  "",
].join("\n");

function repository(
  manifest: Record<string, unknown>,
  files: Record<string, string>,
): string {
  const root = folder("refusal-files-");
  write(root, "package.json", `${JSON.stringify(manifest)}\n`);
  for (const [path, content] of Object.entries(files))
    write(root, path, content);
  return root;
}

async function hits(root: string, path: string) {
  const linter = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: [
      {
        files: ["**/*.ts"],
        languageOptions: { parser: tseslint.parser },
        plugins: { repository: entryRules },
        rules: { [repairRule]: "error", [entryRule]: "error" },
      },
    ],
  });
  const [result] = await linter.lintFiles([join(root, path)]);
  return (result?.messages ?? []).map(({ ruleId, line }) => [ruleId, line]);
}

test("with no refusalFiles setting, Repair: is admitted in refusal-entry.ts and refused in any other file, as before", async () => {
  const root = repository(
    { name: "probe" },
    {
      "scripts/refusal-entry.ts": handWritten,
      "src/shared/refusal-line.ts": handWritten,
    },
  );
  expect(await hits(root, "scripts/refusal-entry.ts")).toEqual([]);
  expect(await hits(root, "src/shared/refusal-line.ts")).toEqual([
    [repairRule, 1],
  ]);
});

test("a file listed in package.json refusalFiles may hold Repair: and export the runEntry an entry point imports, while every other file is still refused", async () => {
  const root = repository(
    { name: "probe", refusalFiles: ["src/shared/refusal-line.ts"] },
    {
      "src/shared/refusal-line.ts": handWritten,
      "src/commands/probe.ts": entryPoint,
      "src/commands/other.ts": handWritten,
      "scripts/refusal-entry.ts": handWritten,
    },
  );
  expect(await hits(root, "src/shared/refusal-line.ts")).toEqual([]);
  expect(await hits(root, "src/commands/probe.ts")).toEqual([]);
  expect(await hits(root, "scripts/refusal-entry.ts")).toEqual([]);
  expect(await hits(root, "src/commands/other.ts")).toEqual([[repairRule, 1]]);
});

test("refusalFiles may list two owners, such as a src helper beside scripts/refusal-entry.ts, and each holds Repair: while other src files are still refused", async () => {
  const root = repository(
    {
      name: "probe",
      refusalFiles: ["src/shared/refusal-line.ts", "src/cli/refusal-text.ts"],
    },
    {
      "scripts/refusal-entry.ts": handWritten,
      "src/shared/refusal-line.ts": handWritten,
      "src/cli/refusal-text.ts": handWritten,
      "src/cli/other.ts": handWritten,
    },
  );
  expect(await hits(root, "scripts/refusal-entry.ts")).toEqual([]);
  expect(await hits(root, "src/shared/refusal-line.ts")).toEqual([]);
  expect(await hits(root, "src/cli/refusal-text.ts")).toEqual([]);
  expect(await hits(root, "src/cli/other.ts")).toEqual([[repairRule, 1]]);
});

test("an entry point importing runEntry from a file refusalFiles does not list is still refused", async () => {
  const root = repository(
    { name: "probe" },
    {
      "src/shared/refusal-line.ts": "export const runEntry = 1;\n",
      "src/commands/probe.ts": entryPoint,
    },
  );
  expect(await hits(root, "src/commands/probe.ts")).toEqual([[entryRule, 7]]);
});

test("a refusalFiles path that does not exist stops the lint run naming the path and a repair, rather than admitting nothing silently", async () => {
  const root = repository(
    { name: "probe", refusalFiles: ["src/shared/refusal-line.ts"] },
    { "src/commands/other.ts": handWritten },
  );
  const stopped = await hits(root, "src/commands/other.ts").then(
    () => "ran",
    (error: unknown) => String(error),
  );
  expect(stopped).toContain(
    `${join(root, "package.json")} "refusalFiles" names "src/shared/refusal-line.ts", which is not a file. A missing refusal file is never read as allowed. Repair: create the file, or remove it from "refusalFiles".`,
  );
});

test("a refusalFiles path that names a folder stops the lint run the same way, since a folder is not a refusal file", async () => {
  const root = repository(
    { name: "probe", refusalFiles: ["src/shared"] },
    {
      "src/shared/refusal-line.ts": handWritten,
      "src/commands/other.ts": handWritten,
    },
  );
  const stopped = await hits(root, "src/commands/other.ts").then(
    () => "ran",
    (error: unknown) => String(error),
  );
  expect(stopped).toContain('names "src/shared", which is not a file.');
});

test("a refusalFiles setting that is not a list of paths stops the lint run naming the package.json", async () => {
  const root = repository(
    { name: "probe", refusalFiles: "src/shared/refusal-line.ts" },
    { "src/commands/other.ts": handWritten },
  );
  const stopped = await hits(root, "src/commands/other.ts").then(
    () => "ran",
    (error: unknown) => String(error),
  );
  expect(stopped).toContain(
    `${join(root, "package.json")} "refusalFiles" must be a list of paths from the folder that holds it.`,
  );
});

test("a listed path written with ./ is the same file, and an entry point may reach its runEntry through a dynamic import or an import with no extension", async () => {
  const root = repository(
    { name: "probe", refusalFiles: ["./src/shared/refusal-line.ts"] },
    {
      "src/shared/refusal-line.ts": handWritten,
      "src/commands/dynamic.ts": [
        "function main(): number {",
        "  return 0;",
        "}",
        "",
        "if (import.meta.main)",
        '  await (await import("../shared/refusal-line.ts")).runEntry(',
        '    { check: "probe", repair: "rerun it" },',
        "    main,",
        "  );",
        "",
      ].join("\n"),
      "src/commands/bare.ts": entryPoint.replace(
        '"../shared/refusal-line.ts"',
        '"../shared/refusal-line"',
      ),
    },
  );
  expect(await hits(root, "src/shared/refusal-line.ts")).toEqual([]);
  expect(await hits(root, "src/commands/dynamic.ts")).toEqual([]);
  expect(await hits(root, "src/commands/bare.ts")).toEqual([]);
});
