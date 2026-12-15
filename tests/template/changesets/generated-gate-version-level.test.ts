import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  generatedGateRepository,
  ROOT,
  runGeneratedGate,
} from "../../support/changesets-gate-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();

function repository(): string {
  const repo = folder("generated-gate-level-");
  generatedGateRepository(repo, {
    "package.json": JSON.stringify({ name: "demo-app", version: "0.0.0" }),
    "src/cli.ts": "export const cli = 1;\n",
  });
  return repo;
}

const emptyRefusal =
  'This branch changes 1 gated path(s) (first: "src/cli.ts") and every changeset it adds is empty (.changeset/empty.md), so none names a package and its version level. Repair: write the package and its version level in the front matter of .changeset/empty.md, as "<package name>": patch, or run bun run --bun changeset add and git add .changeset; then run bun run check:changesets again.\n';

const actionRefusal =
  'The major changeset .changeset/major.md has no line after its first that starts with "Action: ". Repair: under the front matter of .changeset/major.md, write a one-line summary of the change first and then, on a line of its own after it, Action: and what the reader of the major change must do; then run bun run check:changesets again.\n';

test(
  "a gated source change whose only changeset is empty is refused with its Repair, and naming the package's version level passes",
  async () => {
    const repo = repository();
    commitIn(repo, "edit src with an empty changeset", {
      "src/cli.ts": "export const cli = 2;\n",
      ".changeset/empty.md": "---\n---\n\n",
    });
    expect(await runGeneratedGate(repo)).toEqual({
      exit: 1,
      stdout: "",
      stderr: emptyRefusal,
    });
    commitIn(repo, "name the version level", {
      ".changeset/empty.md":
        '---\n"demo-app": patch\n---\n\nChanged the command.\n',
    });
    expect(await runGeneratedGate(repo)).toEqual({
      exit: 0,
      stdout: "",
      stderr: "",
    });
  },
  processWatchdog(2),
);

test(
  "a change to package.json alone with an empty changeset passes, as a version pull request's does",
  async () => {
    const repo = repository();
    commitIn(repo, "bump the version", {
      "package.json": JSON.stringify({ name: "demo-app", version: "0.0.1" }),
      ".changeset/empty.md": "---\n---\n\n",
    });
    expect(await runGeneratedGate(repo)).toEqual({
      exit: 0,
      stdout: "",
      stderr: "",
    });
  },
  processWatchdog(1),
);

const majorCases: readonly (readonly [string, string, number])[] = [
  ["no Action line", "Removed the old flag.\n", 1],
  ["an empty body", "", 1],
  ["Action only on the first line", "Action: stop passing --old.\n", 1],
  ["a bare Action line", "Removed the old flag.\nAction:\n", 1],
  [
    "a summary and then an Action line",
    "Removed the old flag.\n\nAction: stop passing --old.\n",
    0,
  ],
];

test(
  "a major changeset with no Action line after its first is refused with its Repair, and following that Repair passes",
  async () => {
    const results = [];
    for (const [label, body] of majorCases) {
      const repo = repository();
      commitIn(repo, "edit src with a major changeset", {
        "src/cli.ts": "export const cli = 2;\n",
        ".changeset/major.md": `---\n"demo-app": major\n---\n\n${body}`,
      });
      const run = await runGeneratedGate(repo);
      results.push([label, run.exit, run.stderr]);
    }
    expect(results).toEqual(
      majorCases.map(([label, , exit]) => [
        label,
        exit,
        exit === 0 ? "" : actionRefusal,
      ]),
    );
  },
  processWatchdog(5),
);

test(
  "the no-changeset Repair names a version level and never an empty changeset",
  async () => {
    const repo = repository();
    commitIn(repo, "edit src", { "src/cli.ts": "export const cli = 2;\n" });
    expect(await runGeneratedGate(repo)).toEqual({
      exit: 1,
      stdout: "",
      stderr:
        'This branch changes 1 gated path(s) (first: "src/cli.ts") and adds no changeset. Repair: run bun run --bun changeset add and choose patch, minor or major for each package the change reaches, then git add .changeset and run bun run check:changesets again.\n',
    });
  },
  processWatchdog(1),
);

test("the generated gate's Action rule is the template's, word for word", () => {
  const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
  const template = read("src/shared/changesets.ts");
  const generated = read("generated-repository/scripts/check-gated-paths.ts");
  const actionLine = /^export const ACTION_LINE = .*\n/m.exec(template)?.[0];
  const predicate =
    /^export function isMajorWithoutAction\([\s\S]*?\n}\n/m.exec(template)?.[0];
  expect([actionLine, predicate].map((text) => typeof text)).toEqual([
    "string",
    "string",
  ]);
  for (const text of [actionLine, predicate])
    expect(generated).toContain(String(text).replace(/^export /, ""));
});
