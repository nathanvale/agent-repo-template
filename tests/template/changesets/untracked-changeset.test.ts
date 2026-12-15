import { expect, test } from "bun:test";
import {
  generatedGateRepository,
  runGeneratedGate,
  writeFileTree,
} from "../../support/changesets-gate-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();

test(
  "an untracked changeset is not counted, and the refusal's Repair names the git add that counts it",
  async () => {
    const repo = folder("untracked-changeset-");
    generatedGateRepository(repo, {
      "package.json": JSON.stringify({ name: "demo-app", version: "0.0.0" }),
      "src/cli.ts": "export const cli = 1;\n",
    });
    commitIn(repo, "edit src", { "src/cli.ts": "export const cli = 2;\n" });
    writeFileTree(repo, {
      ".changeset/untracked.md":
        '---\n"demo-app": patch\n---\n\nChanged the command.\n',
    });
    expect(await runGeneratedGate(repo)).toEqual({
      exit: 1,
      stdout: "",
      stderr:
        'This branch changes 1 gated path(s) (first: "src/cli.ts") and its changeset .changeset/untracked.md is untracked, so git does not count it. Repair: run git add .changeset/untracked.md, then bun run check:changesets again.\n',
    });
    git(repo, "add", "--", ".changeset/untracked.md");
    expect((await runGeneratedGate(repo)).exit).toBe(0);
  },
  processWatchdog(2),
);
