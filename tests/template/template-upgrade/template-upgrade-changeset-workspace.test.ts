import { expect, test } from "bun:test";
import { readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { writeRepositoryChangeset } from "../../../src/template-upgrade/template-upgrade.ts";
import { ROOT } from "../../support/changesets-gate-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();
const env = { ...process.env, ...gitEnv };

function createWorkspaceRepository(): string {
  const repo = folder("changeset-workspace-");
  initRepository(repo);
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
  const { sha } = commitIn(repo, "base", {
    ".gitignore": "node_modules\n",
    ".changeset/config.json": readFileSync(
      join(ROOT, "generated-repository/changeset/config.json"),
      "utf8",
    ),
    ".changeset/README.md": "# Changesets\n",
    "bun.lock": "",
    "package.json": JSON.stringify({
      name: "demo-workspace",
      private: true,
      workspaces: ["packages/*", "tools/*"],
    }),
    "packages/demo/package.json": JSON.stringify({
      name: "demo",
      version: "0.0.0",
    }),
    "packages/demo/src/index.ts": "export const demo = 1;\n",
    "packages/demo/tests/index.test.ts": "export const ok = true;\n",
    "tools/kit/package.json": JSON.stringify({ name: "kit", version: "0.0.0" }),
    "tools/kit/src/index.ts": "export const kit = 1;\n",
  });
  git(repo, "update-ref", "refs/remotes/origin/main", sha);
  git(repo, "checkout", "--quiet", "-b", "template-upgrade/workspace");
  return repo;
}

function changesetFiles(repo: string): string[] {
  return readdirSync(join(repo, ".changeset"))
    .filter((name) => name.endsWith(".md") && name !== "README.md")
    .sort();
}

function writeChangeset(repo: string, changedPaths: readonly string[]) {
  return writeRepositoryChangeset({
    repository: repo,
    worktree: repo,
    fileName: "template-upgrade-1234567.md",
    summary: "Upgraded template 7654321 to 1234567",
    env,
    changedPaths,
  });
}

test(
  "on a Workspace repository the changeset writer names each Workspace package whose src/ or package.json changed",
  async () => {
    const repo = createWorkspaceRepository();
    write(repo, "packages/demo/src/index.ts", "export const demo = 2;\n");
    write(repo, "tools/kit/package.json", '{"name":"kit","version":"0.0.1"}');

    const written = await writeChangeset(repo, [
      "packages/demo/src/index.ts",
      "tools/kit/package.json",
    ]);

    expect(written).toMatchObject({
      path: ".changeset/template-upgrade-1234567.md",
      level: "patch",
      summary: "Upgraded template 7654321 to 1234567",
    });
    expect(changesetFiles(repo)).toEqual(["template-upgrade-1234567.md"]);
    const text = readFileSync(
      join(repo, ".changeset/template-upgrade-1234567.md"),
      "utf8",
    );
    expect(text).toContain('"demo": patch');
    expect(text).toContain('"kit": patch');
    expect(text).not.toContain("demo-workspace");
  },
  processWatchdog(2),
);

test(
  "on a Workspace repository a tests/ change writes no changeset, and a root package.json change alone writes an empty one",
  async () => {
    const repo = createWorkspaceRepository();
    expect(
      await writeChangeset(repo, ["packages/demo/tests/index.test.ts"]),
    ).toBeUndefined();
    expect(changesetFiles(repo)).toEqual([]);

    const empty = await writeChangeset(repo, ["package.json"]);
    expect(empty).toMatchObject({
      path: ".changeset/template-upgrade-1234567.md",
      level: "none",
    });
    const text = readFileSync(
      join(repo, ".changeset/template-upgrade-1234567.md"),
      "utf8",
    );
    expect(text).toBe("---\n\n---\n\nUpgraded template 7654321 to 1234567\n");
  },
  processWatchdog(2),
);

test(
  "on a Workspace repository a changeset already added for every changed package covers the change, and any added changeset covers a root package.json change alone",
  async () => {
    const repo = createWorkspaceRepository();
    commitIn(repo, "existing work", {
      "packages/demo/src/index.ts": "export const demo = 3;\n",
      ".changeset/existing.md": '---\n"demo": minor\n---\n\nExisting.\n',
    });
    expect(
      await writeChangeset(repo, ["packages/demo/src/index.ts"]),
    ).toBeUndefined();
    expect(await writeChangeset(repo, ["package.json"])).toBeUndefined();

    const uncovered = await writeChangeset(repo, [
      "packages/demo/src/index.ts",
      "tools/kit/src/index.ts",
    ]);
    expect(uncovered).toMatchObject({ level: "patch" });
    const text = readFileSync(
      join(repo, ".changeset/template-upgrade-1234567.md"),
      "utf8",
    );
    expect(text).toContain('"demo": patch');
    expect(text).toContain('"kit": patch');
  },
  processWatchdog(2),
);
