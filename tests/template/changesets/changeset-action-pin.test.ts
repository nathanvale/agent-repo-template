import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readChangesets } from "@changesets/read";
import { ACTION_LINE } from "../../../src/shared/changesets.ts";
import { testFolder } from "../../support/test-folder.ts";

const repoRoot = resolve(import.meta.dir, "../../..");
const minor = '---\n"bun-typescript-template": minor\n---\n\n';

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function plantedPinRoot(packageJson: unknown, content: string): string {
  const root = testFolder("changeset-action-pin-");
  created.push(root);
  mkdirSync(join(root, ".changeset"));
  writeFileSync(join(root, ".changeset/README.md"), "# Changesets\n");
  writeFileSync(join(root, ".changeset/x.md"), content);
  writeFileSync(join(root, "package.json"), JSON.stringify(packageJson));
  return root;
}

const pinMoveScriptRun = /\bbun run (pin(?:[:-]\w+)*)\b/g;

function declaredScripts(packageJson: unknown): ReadonlySet<string> {
  if (typeof packageJson !== "object" || packageJson === null) return new Set();
  const scripts: unknown = Reflect.get(packageJson, "scripts");
  if (typeof scripts !== "object" || scripts === null) return new Set();
  return new Set(Object.keys(scripts));
}

async function changesetActionPinMoveScriptProblems(
  root: string,
): Promise<string[]> {
  const scripts = declaredScripts(
    await Bun.file(join(root, "package.json")).json(),
  );
  const changesets = await readChangesets(root);
  const problems: string[] = [];
  for (const changeset of changesets) {
    const actionLines = changeset.summary
      .split("\n")
      .filter((line) => ACTION_LINE.test(line));
    for (const line of actionLines) {
      for (const match of line.matchAll(pinMoveScriptRun)) {
        const script = match[1];
        if (script === undefined || scripts.has(script)) continue;
        problems.push(
          `.changeset/${changeset.id}.md Action line runs bun run ${script}, and package.json declares no ${script} script. Repair: name the Pin script package.json declares (bun run pin:plan to preview, bun run pin:move to move).`,
        );
      }
    }
  }
  return problems;
}

test("every pending changeset Action line that runs a Pin script names one package.json declares", async () => {
  expect(await changesetActionPinMoveScriptProblems(repoRoot)).toEqual([]);
});

const pinScriptPhrasings: readonly ((script: string) => string)[] = [
  (script) =>
    `Move your Pin with bun run ${script} <full kernel commit> --repository <path>.`,
  (script) => `Run \`bun run ${script}\` from a starter kit checkout.`,
  (script) => `Then run bun run ${script}.`,
];

test("property: across generated Pin scripts and phrasings, declared scripts pass and their removed hyphen spellings fail", async () => {
  const verbs = ["verify", "plan", "move", "report"] as const;
  for (const verb of verbs) {
    const declared = `pin:${verb}`;
    const removed = `pin-${verb}`;
    const packageJson = { name: "demo", scripts: { [declared]: "true" } };
    for (const formatAction of pinScriptPhrasings) {
      const admitted = plantedPinRoot(
        packageJson,
        `${minor}Summary.\n\nAction: ${formatAction(declared)}\n`,
      );
      expect(await changesetActionPinMoveScriptProblems(admitted)).toEqual([]);

      const refused = plantedPinRoot(
        packageJson,
        `${minor}Summary.\n\nAction: ${formatAction(removed)}\n`,
      );
      expect(await changesetActionPinMoveScriptProblems(refused)).toEqual([
        `.changeset/x.md Action line runs bun run ${removed}, and package.json declares no ${removed} script. Repair: name the Pin script package.json declares (bun run pin:plan to preview, bun run pin:move to move).`,
      ]);
    }
  }
});

test("ignores a removed Pin script named in a summary line and words that only start with pin", async () => {
  const root = plantedPinRoot(
    { name: "demo", scripts: { "pin:move": "true" } },
    `${minor}Added --plan to bun run pin-move.\n\nAction: Run bun run pinned-check, then bun run pin:move.\n`,
  );
  expect(await changesetActionPinMoveScriptProblems(root)).toEqual([]);
});
