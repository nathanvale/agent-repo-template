import { expect, test } from "bun:test";
import { readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  addRepositoryChangeset,
  writeRepositoryChangeset,
} from "../../../src/template-upgrade/template-upgrade.ts";
import { ROOT } from "../../support/changesets-gate-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { writeScriptedBun } from "../../support/template-upgrade-fixture.ts";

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

function writeChangeset(
  repo: string,
  changedPaths: readonly string[],
  worktree = repo,
) {
  return writeRepositoryChangeset({
    repository: repo,
    worktree,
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

async function refusal(written: Promise<unknown>): Promise<unknown> {
  try {
    await written;
  } catch (error) {
    return error;
  }
  return undefined;
}

test(
  "on a Workspace repository the changeset writer refuses a workspaces field that is neither an array nor an object",
  async () => {
    const repo = createWorkspaceRepository();
    write(
      repo,
      "package.json",
      JSON.stringify({ name: "demo-workspace", private: true, workspaces: 5 }),
    );
    expect(
      await refusal(writeChangeset(repo, ["packages/demo/src/index.ts"])),
    ).toMatchObject({
      code: "changeset_package_missing",
      message: `package.json: workspaces must be an array or an object with a "packages" array. (in ${repo})`,
      repair:
        'write workspaces as ["packages/*"] or { "packages": ["packages/*"] }.',
    });
  },
  processWatchdog(2),
);

test(
  "the changeset writer refuses a conflicted worktree root package.json instead of reading the main checkout's",
  async () => {
    const repo = createWorkspaceRepository();
    const worktree = folder("changeset-workspace-worktree-");
    git(repo, "worktree", "add", "--quiet", "--detach", worktree);
    write(
      worktree,
      "package.json",
      '<<<<<<< ours\n{"name":"demo-workspace","workspaces":["packages/*"]}\n=======\n{}\n>>>>>>> new\n',
    );
    expect(
      await refusal(
        writeChangeset(repo, ["packages/demo/src/index.ts"], worktree),
      ),
    ).toMatchObject({
      code: "changeset_package_missing",
      message: `package.json in ${worktree} is not valid JSON`,
    });
  },
  processWatchdog(2),
);

test(
  "on a Workspace repository the changeset writer refuses a Workspace package.json that is not valid JSON instead of dropping the package",
  async () => {
    const repo = createWorkspaceRepository();
    write(repo, "packages/demo/package.json", "{");
    expect(
      await refusal(writeChangeset(repo, ["packages/demo/src/index.ts"])),
    ).toMatchObject({
      code: "changeset_package_missing",
      message: `packages/demo/package.json in ${repo} is not valid JSON`,
      repair:
        'fix packages/demo/package.json so it is a valid JSON object with a non-empty "name", then rerun',
    });
  },
  processWatchdog(2),
);

test(
  "in a template Workspace repository a change to an ignored @repo package names the root package, the repository's one version, and a package changesets versions keeps its own name",
  async () => {
    const repo = folder("changeset-ignored-");
    initRepository(repo);
    symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
    const { sha } = commitIn(repo, "base", {
      ".gitignore": "node_modules\n",
      ".changeset/config.json": JSON.stringify({
        ...JSON.parse(
          readFileSync(
            join(ROOT, "generated-repository/changeset/config.json"),
            "utf8",
          ),
        ),
        ...JSON.parse(
          readFileSync(
            join(ROOT, "generated-repository/overlay/.changeset/config.json"),
            "utf8",
          ),
        ),
      }),
      ".changeset/README.md": "# Changesets\n",
      "bun.lock": "",
      "package.json": JSON.stringify({
        name: "demo-app",
        version: "0.0.0",
        private: true,
        workspaces: { packages: [".", "packages/*", "tools/*"] },
      }),
      "packages/test-support/package.json": JSON.stringify({
        name: "@repo/test-support",
        version: "0.0.0",
        private: true,
      }),
      "packages/test-support/src/index.ts": "export const support = 1;\n",
      "tools/kit/package.json": JSON.stringify({
        name: "kit",
        version: "0.0.0",
      }),
      "tools/kit/src/index.ts": "export const kit = 1;\n",
    });
    git(repo, "update-ref", "refs/remotes/origin/main", sha);
    git(repo, "checkout", "--quiet", "-b", "template-upgrade/workspace");
    write(
      repo,
      "packages/test-support/src/index.ts",
      "export const support = 2;\n",
    );
    write(repo, "tools/kit/src/index.ts", "export const kit = 2;\n");

    const written = await writeChangeset(repo, [
      "packages/test-support/src/index.ts",
      "tools/kit/src/index.ts",
    ]);

    expect(written).toMatchObject({ level: "patch" });
    expect(
      readFileSync(
        join(repo, ".changeset/template-upgrade-1234567.md"),
        "utf8",
      ),
    ).toBe(
      '---\n"demo-app": patch\n"kit": patch\n---\n\nUpgraded template 7654321 to 1234567\n',
    );
  },
  processWatchdog(2),
);

function writeIgnore(repo: string, ignore: unknown): void {
  const config: unknown = JSON.parse(
    readFileSync(join(repo, ".changeset/config.json"), "utf8"),
  );
  write(
    repo,
    ".changeset/config.json",
    JSON.stringify(Object.assign({}, config, { ignore })),
  );
}

async function refusals(
  repo: string,
  ignores: readonly unknown[],
): Promise<unknown[]> {
  const refused: unknown[] = [];
  for (const ignore of ignores) {
    writeIgnore(repo, ignore);
    refused.push(
      await refusal(writeChangeset(repo, ["tools/kit/src/index.ts"])),
    );
  }
  return refused;
}

test(
  "the changeset writer refuses a .changeset/config.json ignore that is not an array of non-empty strings instead of dropping it",
  async () => {
    const repo = createWorkspaceRepository();
    const malformed = ["kit", { kit: true }, null, [5], ["kit", ""]];
    expect(await refusals(repo, malformed)).toMatchObject(
      malformed.map(() => ({
        code: "changeset_config_invalid",
        message: `.changeset/config.json in ${repo}: "ignore" must be an array of non-empty strings`,
        repair:
          'write "ignore" as an array of package names or "@scope/*" globs, such as ["@repo/*"], then rerun',
      })),
    );
    expect(changesetFiles(repo)).toEqual([]);
  },
  processWatchdog(2),
);

test(
  "the changeset writer refuses an ignore entry that is neither a package name nor an @scope/* glob, and names the root package for an ignored package name",
  async () => {
    const repo = createWorkspaceRepository();
    const unsupported = [
      "!kit",
      "@repo/**",
      "{kit,demo}",
      "k?t",
      "*",
      "@repo/te*",
      "tools/kit",
      " kit",
    ];
    expect(
      await refusals(
        repo,
        unsupported.map((entry) => [entry]),
      ),
    ).toMatchObject(
      unsupported.map((entry) => ({
        code: "changeset_config_invalid",
        message: `.changeset/config.json in ${repo}: ignore entry ${JSON.stringify(entry)} is not a package name or an "@scope/*" glob, the only forms the upgrade matches as Changesets does`,
        repair:
          'list each ignored package by its name or as "@scope/*" in .changeset/config.json, then rerun',
      })),
    );
    expect(changesetFiles(repo)).toEqual([]);

    write(
      repo,
      "package.json",
      JSON.stringify({
        name: "demo-workspace",
        version: "0.0.0",
        private: true,
        workspaces: [".", "packages/*", "tools/*"],
      }),
    );
    writeIgnore(repo, ["kit"]);
    expect(
      await writeChangeset(repo, ["tools/kit/src/index.ts"]),
    ).toMatchObject({ level: "patch" });
    expect(
      readFileSync(
        join(repo, ".changeset/template-upgrade-1234567.md"),
        "utf8",
      ),
    ).toBe(
      '---\n"demo-workspace": patch\n---\n\nUpgraded template 7654321 to 1234567\n',
    );
  },
  processWatchdog(2),
);

test(
  "the changeset writer refuses an ignored package's change when the root package is not a Workspace package, instead of naming a package Changesets cannot find",
  async () => {
    const repo = createWorkspaceRepository();
    writeIgnore(repo, ["kit"]);
    expect(
      await refusal(writeChangeset(repo, ["tools/kit/src/index.ts"])),
    ).toMatchObject({
      code: "changeset_package_missing",
      message: `.changeset/config.json ignores kit, and package.json in ${repo} does not list "." in workspaces, so no package Changesets versions can carry the change`,
      repair:
        'add "." to workspaces in package.json so the root package carries an ignored package\'s change, or remove kit from "ignore" in .changeset/config.json, then rerun',
    });
    expect(changesetFiles(repo)).toEqual([]);
  },
  processWatchdog(2),
);

const changesetCases: readonly (readonly string[])[] = [
  ["package.json"],
  ["packages/demo/src/index.ts"],
  ["packages/demo/src/index.ts", "tools/kit/package.json"],
  ["tools/kit/src/index.ts", "packages/demo/package.json"],
];

test(
  "for each package set the upgrade's changeset file is byte for byte the file changeset add writes",
  async () => {
    const written: string[] = [];
    const added: string[] = [];
    for (const changedPaths of changesetCases) {
      const direct = createWorkspaceRepository();
      const cli = createWorkspaceRepository();
      await writeChangeset(direct, changedPaths);
      await addRepositoryChangeset({
        repository: cli,
        worktree: cli,
        fileName: "template-upgrade-1234567.md",
        summary: "Upgraded template 7654321 to 1234567",
        env,
        changedPaths,
      });
      written.push(
        readFileSync(
          join(direct, ".changeset/template-upgrade-1234567.md"),
          "utf8",
        ),
      );
      added.push(
        readFileSync(
          join(cli, ".changeset/template-upgrade-1234567.md"),
          "utf8",
        ),
      );
    }
    expect(written).toHaveLength(changesetCases.length);
    expect(written).toEqual(added);
  },
  processWatchdog(6),
);

function scriptedCliEnv(prefix: string, body: string) {
  return writeScriptedBun(
    folder,
    prefix,
    `#!/bin/sh\necho "$*" >> __LEDGER__\n${body}`,
  ).env;
}

function addWithScriptedCli(repo: string, cliEnv: typeof env) {
  return addRepositoryChangeset({
    repository: repo,
    worktree: repo,
    fileName: "template-upgrade-1234567.md",
    summary: "Upgraded template 7654321 to 1234567",
    env: cliEnv,
    changedPaths: ["packages/demo/src/index.ts"],
  });
}

test(
  "the changeset add writer Pin move uses refuses when changeset add fails, with a plain bun install repair, or creates other than one file",
  async () => {
    const failing = createWorkspaceRepository();
    const failed = await refusal(
      addWithScriptedCli(
        failing,
        scriptedCliEnv(
          "changeset-fail-bun-",
          'echo "error: Script not found \\"changeset\\"" >&2\nexit 1\n',
        ),
      ),
    );
    expect(failed).toMatchObject({ code: "changeset_add_failed" });
    const failedRefusal = failed as { message: string; repair: string };
    expect(failedRefusal.message).toContain('Script not found "changeset"');
    expect(failedRefusal.repair).toContain(`run bun install in ${failing}`);
    expect(failedRefusal.repair).not.toContain("--frozen-lockfile");
    expect(failedRefusal.repair).toContain("changeset add --patch demo");

    const zero = createWorkspaceRepository();
    expect(
      await refusal(
        addWithScriptedCli(
          zero,
          scriptedCliEnv("changeset-zero-bun-", "exit 0\n"),
        ),
      ),
    ).toMatchObject({
      code: "changeset_add_unexpected_files",
      message:
        "expected changeset add to create 1 file under .changeset/, found 0",
    });

    const two = createWorkspaceRepository();
    expect(
      await refusal(
        addWithScriptedCli(
          two,
          scriptedCliEnv(
            "changeset-two-bun-",
            "printf -- '---\\n---\\n\\nOne\\n' > .changeset/one-file.md\nprintf -- '---\\n---\\n\\nTwo\\n' > .changeset/two-file.md\nexit 0\n",
          ),
        ),
      ),
    ).toMatchObject({
      code: "changeset_add_unexpected_files",
      message:
        "expected changeset add to create 1 file under .changeset/, found 2 (one-file.md, two-file.md)",
    });
  },
  processWatchdog(2),
);
