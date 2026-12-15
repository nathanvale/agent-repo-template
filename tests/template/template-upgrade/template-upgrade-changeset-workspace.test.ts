import { expect, test } from "bun:test";
import { readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { writeChangesetFile } from "../../../src/template-upgrade/template-upgrade.ts";
import { ROOT } from "../../support/changesets-gate-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import { createWorkspaceRepository } from "../../support/changeset-workspace-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();
const env = { ...process.env, ...gitEnv };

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
  return writeChangesetFile({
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
    const repo = createWorkspaceRepository(folder);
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
    const repo = createWorkspaceRepository(folder);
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
    const repo = createWorkspaceRepository(folder);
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

function listGatedPaths(repo: string, workspaces: readonly string[]): void {
  write(
    repo,
    "package.json",
    JSON.stringify({
      name: "demo-workspace",
      private: true,
      workspaces,
      changesets: { gatedPaths: ["skills/**", "packages/*/skills/**"] },
    }),
  );
}

function writtenText(repo: string): string {
  return readFileSync(
    join(repo, ".changeset/template-upgrade-1234567.md"),
    "utf8",
  );
}

test(
  "on a Workspace repository a change to a path package.json lists under changesets.gatedPaths names the package that holds it, never an empty changeset the generated gate refuses",
  async () => {
    const repo = createWorkspaceRepository(folder);
    listGatedPaths(repo, [".", "packages/*", "tools/*"]);
    expect(
      await writeChangeset(repo, ["package.json", "skills/review.md"]),
    ).toMatchObject({ level: "patch" });
    expect(writtenText(repo)).toContain('"demo-workspace": patch');

    const inPackage = createWorkspaceRepository(folder);
    listGatedPaths(inPackage, ["packages/*", "tools/*"]);
    expect(
      await writeChangeset(inPackage, ["packages/demo/skills/review.md"]),
    ).toMatchObject({ level: "patch" });
    expect(writtenText(inPackage)).toContain('"demo": patch');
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
    const repo = createWorkspaceRepository(folder);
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
  "on a one-package repository a change to a listed gated path alone names the package, so the generated gate finds a changeset",
  async () => {
    const repo = createWorkspaceRepository(folder);
    write(
      repo,
      "package.json",
      JSON.stringify({
        name: "demo-app",
        changesets: { gatedPaths: ["skills/**"] },
      }),
    );
    expect(await writeChangeset(repo, ["skills/review.md"])).toMatchObject({
      level: "patch",
    });
    expect(writtenText(repo)).toContain('"demo-app": patch');
    expect(
      await writeChangeset(repo, ["docs/review.md"], repo),
    ).toBeUndefined();
  },
  processWatchdog(2),
);

test(
  "on a Workspace repository whose root is not a package, a change to a listed gated path outside every package is refused with a Repair, never written as an empty changeset",
  async () => {
    const repo = createWorkspaceRepository(folder);
    listGatedPaths(repo, ["packages/*", "tools/*"]);
    expect(
      await refusal(writeChangeset(repo, ["package.json", "skills/review.md"])),
    ).toMatchObject({
      code: "changeset_package_missing",
      message:
        "skills/review.md matches changesets.gatedPaths in package.json, and package.json in " +
        repo +
        ' does not list "." in workspaces, so no package Changesets versions can carry the change',
      repair:
        'add "." to workspaces in package.json so the root package carries a listed gated path\'s change, or move the path into a Workspace package, then rerun',
    });
    expect(changesetFiles(repo)).toEqual([]);
  },
  processWatchdog(2),
);

test(
  "the changeset writer refuses a conflicted worktree root package.json instead of reading the main checkout's",
  async () => {
    const repo = createWorkspaceRepository(folder);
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
    const repo = createWorkspaceRepository(folder);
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
    const repo = createWorkspaceRepository(folder);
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
    const repo = createWorkspaceRepository(folder);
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
    const repo = createWorkspaceRepository(folder);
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
