import { expect, test } from "bun:test";
import { readFileSync, symlinkSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ROOT,
  bootstrapCliFixture,
  invokeIn,
  runIn,
  stageGeneratedRepository,
} from "../../support/bootstrap-cli-fixture.ts";
import { git } from "../../support/git-fixture.ts";

const temporaryRoot = bootstrapCliFixture();

const ruleSources = ["config/entry-rules.mjs", "config/payload-rules.mjs"];

const requiredFileNames = [
  "branch-changes.ts",
  "refusal-entry.ts",
  "strict-text.ts",
];

test("every file name a template lint rule requires is listed here, so the names check test below covers each one", () => {
  const named = new Set<string>();
  for (const source of ruleSources) {
    const text = readFileSync(join(ROOT, source), "utf8");
    for (const found of text.matchAll(/isOwnerFile\([^,]+,\s*"([^"]+)"\)/g))
      named.add(found[1] ?? "");
    for (const found of text.matchAll(/\(\?:\^\|\\\/\)([a-z-]+)\\\.ts\$/g))
      named.add(`${found[1] ?? ""}.ts`);
  }
  named.delete("cli.ts");
  expect([...named].toSorted()).toEqual(requiredFileNames);
});

test("a generated repository's names check accepts a new file under every file name a template lint rule requires, in src/shared/, whatever words its glossary holds", async () => {
  const destination = join(temporaryRoot(), "lint-rule-file-names");
  const result = await invokeIn(ROOT, process.env, [
    "--destination",
    destination,
    "--source-packet",
    "https://example.test/packets/x.md",
    "--json",
  ]);
  expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  stageGeneratedRepository(destination);
  git(destination, "commit", "--quiet", "--no-verify", "-m", "bootstrap");
  symlinkSync(join(ROOT, "node_modules"), join(destination, "node_modules"));
  await writeFile(
    join(destination, "GLOSSARY.md"),
    "# Glossary\n\n**Gizmo**:\nA thing this fixture names.\n",
  );
  git(destination, "add", "--", "GLOSSARY.md");
  await mkdir(join(destination, "src/shared"), { recursive: true });
  await mkdir(join(destination, "src/gizmo"), { recursive: true });
  const added = [
    "src/shared/gizmo.ts",
    ...requiredFileNames.map((name) => `src/gizmo/${name}`),
  ];
  for (const path of added)
    await writeFile(join(destination, path), "export const value = 1;\n");
  git(destination, "add", "--", ...added);
  const names = await runIn(
    destination,
    ["run", "--silent", "check:names", "--staged"],
    {},
  );
  expect({ exitCode: names.exitCode, stderr: names.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
}, 180_000);
