import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./changesets-gate-fixture.ts";
import { commitIn, git, initRepository } from "./git-fixture.ts";

export function createWorkspaceRepository(
  folder: (prefix: string) => string,
): string {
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
