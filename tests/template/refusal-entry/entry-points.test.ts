import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { signalEntries } from "../../../config/entry-rules.mjs";
import { entryRuleHits } from "../../support/refusal-entry-fixture.ts";
import { root, syntaxLintRuleHits } from "../../support/template-lint.ts";

const sweptFolders = ["src", "scripts", "generated-repository"];
const shippedScripts = "generated-repository/scripts/";
const recordedException = "scripts/skip-branch-gates.ts";
const rawEntry =
  "if (import.meta.main) {\n  process.exitCode = run(process.cwd());\n}\n";

test("the template's eslint.config.mjs turns the entry rule on for scripts/ and src/", async () => {
  for (const filePath of ["scripts/probe.ts", "src/probe/probe.ts"])
    expect(
      (
        await syntaxLintRuleHits(
          "repository/entry-names-repair",
          filePath,
          rawEntry,
        )
      ).map(({ line }) => line),
    ).toEqual([1]);
});

function entryFiles(): string[] {
  return sweptFolders.flatMap((folder) =>
    [...new Bun.Glob("**/*.ts").scanSync({ cwd: join(root, folder) })]
      .map((path) => join(folder, path))
      .filter((path) =>
        readFileSync(join(root, path), "utf8").includes("import.meta.main"),
      ),
  );
}

function shippedPath(path: string): string {
  return path.startsWith(shippedScripts)
    ? `scripts/${path.slice(shippedScripts.length)}`
    : path;
}

test("the entry rule's one signal entry is skip-branch-gates, whose exit 1 is a signal and not a refusal", () => {
  expect(signalEntries.map(({ path }) => path)).toEqual([recordedException]);
  for (const { reason } of signalEntries) expect(reason).toContain("signal");
});

test("every entry point in src/, scripts/ and generated-repository/ ends in a refusal entry, apart from its signal entry", () => {
  const signals = new Set(signalEntries.map(({ path }) => path));
  const files = entryFiles();
  expect(files.length).toBeGreaterThanOrEqual(26);
  expect(files).toContain(`${shippedScripts}skip-branch-gates.ts`);
  const hits = files
    .filter((path) => !signals.has(shippedPath(path)))
    .flatMap((path) =>
      entryRuleHits(readFileSync(join(root, path), "utf8"), path).map(
        (message) => `${path}: ${message}`,
      ),
    );
  expect(hits).toEqual([]);
});
