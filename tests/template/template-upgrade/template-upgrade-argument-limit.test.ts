import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { commitTemplateUpgradeWorktree } from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";

const folder = ownedFolders();

// Platform: a spawn whose arguments outgrow the system limit fails with E2BIG.
// macOS allows 1 MiB of arguments and environment. Linux allows 128 KiB in
// one argument, and a quarter of the stack limit in all of them, never more
// than 6 MiB, so a runner with a large stack accepts a few MiB of paths.
const overOneArgument = 2_400_000;
const overEveryArgumentList = 7 * 1024 * 1024;
// Platform: macOS refuses a whole path over 1024 bytes, so two folder levels
// make each path long while it stays under that with the test folder in front.
const folderName = "f".repeat(250);
const pathFolder = `${folderName}/${"g".repeat(250)}`;

function upgradedRepository(prefix: string): string {
  const root = folder(prefix);
  initRepository(root);
  git(root, "commit", "--quiet", "--allow-empty", "-m", "base");
  return root;
}

function longPaths(): string[] {
  const paths: string[] = [];
  for (let index = 0, size = 0; size <= overEveryArgumentList; index += 1) {
    const path = `${pathFolder}/${String(index).padStart(6, "0")}${"n".repeat(240)}.md`;
    paths.push(path);
    size += path.length + 1;
  }
  return paths;
}

function writeFiles(root: string, paths: readonly string[]): void {
  mkdirSync(join(root, pathFolder), { recursive: true });
  for (const path of paths) writeFileSync(join(root, path), "upgraded\n");
}

const env = { ...inherited(), ...gitEnv };

test("an upgrade commit message longer than one argument list is committed whole", async () => {
  const root = upgradedRepository("argument-limit-message-");
  writeFileSync(join(root, "README.md"), "upgraded\n");
  const message = `Upgrade template\n\n${"- changeset line\n".repeat(overOneArgument / 17)}`;

  const commit = await commitTemplateUpgradeWorktree({
    worktree: root,
    message,
    addedFallowIgnorePatterns: [],
    env,
  });

  expect(commit).toBe(git(root, "rev-parse", "HEAD"));
  expect(`${git(root, "log", "-1", "--format=%B")}\n`).toBe(message);
  expect(git(root, "status", "--porcelain")).toBe("");
}, 60_000);

test("an upgrade that adds more paths than fit in one argument list stages and commits every one", async () => {
  const root = upgradedRepository("argument-limit-added-");
  const paths = longPaths();
  writeFiles(root, paths);

  await commitTemplateUpgradeWorktree({
    worktree: root,
    message: "Upgrade",
    addedFallowIgnorePatterns: [],
    env,
  });

  expect(git(root, "ls-files", "-z").split("\0").filter(Boolean)).toEqual(
    [...paths].sort(),
  );
  expect(git(root, "status", "--porcelain")).toBe("");
}, 60_000);

test("an upgrade that deletes more paths than fit in one argument list stages and commits every deletion", async () => {
  const root = upgradedRepository("argument-limit-deleted-");
  const paths = longPaths();
  writeFiles(root, paths);
  writeFileSync(join(root, "README.md"), "kept\n");
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "-m", "many files");
  rmSync(join(root, folderName), { recursive: true });

  await commitTemplateUpgradeWorktree({
    worktree: root,
    message: "Upgrade",
    addedFallowIgnorePatterns: [],
    env,
  });

  expect(git(root, "ls-files")).toBe("README.md");
  expect(git(root, "status", "--porcelain")).toBe("");
}, 60_000);
