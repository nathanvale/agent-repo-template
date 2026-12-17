import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedFolders } from "./fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "./git-fixture.ts";
import { spawnBounded } from "./process.ts";

export const ROOT = resolve(import.meta.dir, "../..");

export function writeFileTree(
  root: string,
  files: Record<string, string>,
): void {
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = join(root, relativePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }
}

export function templateGateFixture() {
  const folder = ownedFolders();

  function createTemplateFixtureRepo(): {
    readonly repo: string;
    readonly baseSha: string;
  } {
    const repo = folder("check-gated-template-");
    initRepository(repo);
    symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
    const { sha: baseSha } = commitIn(repo, "base", {
      ".changeset/config.json": readFileSync(
        join(ROOT, ".changeset/config.json"),
        "utf8",
      ),
      ".changeset/README.md": "# Changesets\n",
      "README.md": "# Template\n",
      "generated-repository/application/src/cli.ts": "export const cli = 1;\n",
      "src/shared/recipe.ts": "export const recipe = 1;\n",
      "docs/guide.md": "# Guide\n",
    });
    git(repo, "update-ref", "refs/remotes/origin/main", baseSha);
    return { repo, baseSha };
  }

  function resetFixture(repo: string, sha: string): void {
    git(repo, "checkout", "--force", "--quiet", "--detach", sha);
    git(repo, "clean", "-fdq", "-e", "node_modules");
  }

  async function runTemplateGate(
    repo: string,
    args: readonly string[],
    extraEnv: Readonly<Record<string, string>> = {},
  ) {
    const run = await spawnBounded(
      [
        process.execPath,
        join(ROOT, "src", "cli.ts"),
        "changesets",
        "gate",
        "--root",
        repo,
        ...args,
        "--json",
      ],
      {
        cwd: repo,
        env: { ...inherited(), ...gitEnv, ...extraEnv },
        processGroup: true,
      },
    );
    const envelope: unknown = JSON.parse(run.stdout || "{}");
    const message: unknown = Reflect.get(Object(envelope), "message");
    return { code: run.exit, stderr: String(message), stdout: run.stdout };
  }

  function checkTemplateGate(repo: string, baseRef: string) {
    return runTemplateGate(repo, ["--base", baseRef]);
  }

  return {
    folder,
    createTemplateFixtureRepo,
    resetFixture,
    runTemplateGate,
    checkTemplateGate,
  };
}

export function generatedGateRepository(
  repo: string,
  files: Record<string, string>,
): string {
  initRepository(repo);
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
  const copied = (path: string) => readFileSync(join(ROOT, path), "utf8");
  const { sha } = commitIn(repo, "base", {
    ".changeset/config.json": copied(
      "generated-repository/changeset/config.json",
    ),
    ".changeset/README.md": "# Changesets\n",
    "scripts/check-gated-paths.ts": copied(
      "generated-repository/scripts/check-gated-paths.ts",
    ),
    "scripts/branch-changes.ts": copied(
      "generated-repository/scripts/branch-changes.ts",
    ),
    "scripts/strict-text.ts": copied(
      "generated-repository/scripts/strict-text.ts",
    ),
    "scripts/git-environment.ts": copied("scripts/git-environment.ts"),
    "scripts/package-lister.ts": copied("scripts/package-lister.ts"),
    "scripts/refusal-entry.ts": copied(
      "generated-repository/scripts/refusal-entry.ts",
    ),
    ...files,
  });
  git(repo, "update-ref", "refs/remotes/origin/main", sha);
  return sha;
}

export function runGeneratedGate(
  repo: string,
  callerEnv: Readonly<Record<string, string>> = {},
) {
  return spawnBounded([process.execPath, "scripts/check-gated-paths.ts"], {
    cwd: repo,
    env: {
      ...inherited(),
      ...gitEnv,
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      ...callerEnv,
    },
    processGroup: true,
  });
}
