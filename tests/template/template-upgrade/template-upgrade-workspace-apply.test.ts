import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  applyNoCheckJsonArgs,
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();
const TURBO_EXTENDS = "$TURBO_EXTENDS$";
const FRONT_DOOR_OVERLAY =
  "generated-repository/overlay/packages/front-door-package";

function field(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function changedRows(result: unknown): string[] {
  const rows = field(result, "rows");
  return (Array.isArray(rows) ? rows : [])
    .map((row: unknown) => ({
      outcome: String(field(row, "outcome")),
      ownerLabel: String(field(row, "ownerLabel")),
      path: String(field(row, "path")),
    }))
    .filter((row) => row.outcome !== "untouched")
    .map((row) => `${row.outcome} ${row.ownerLabel} ${row.path}`)
    .toSorted();
}

function jsonAt(root: string, revision: string, path: string): unknown {
  return JSON.parse(git(root, "show", `${revision}:${path}`));
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function withKeys(text: string, keys: Record<string, unknown>): string {
  return `${JSON.stringify({ ...record(JSON.parse(text)), ...keys }, null, 2)}\n`;
}

function withTestOutputs(text: string, outputs: readonly string[]): string {
  const configuration: unknown = JSON.parse(text);
  const tasks = record(field(configuration, "tasks"));
  const testTask = record(field(tasks, "test"));
  return `${JSON.stringify(
    {
      ...record(configuration),
      tasks: { ...tasks, test: { ...testTask, outputs } },
    },
    null,
    2,
  )}\n`;
}

async function applyNoCheck(
  repo: string,
  templateClone: string,
  targetCommit: string,
) {
  const applied = await invokeTemplateUpgradeMain(
    captureStream(process.stdout),
    captureStream(process.stderr),
    applyNoCheckJsonArgs(repo, targetCommit),
    { templateRoot: templateClone, env: templateUpgradeEnv() },
  );
  const result: unknown =
    applied.stdout === "" ? undefined : JSON.parse(applied.stdout);
  return {
    exitCode: applied.exitCode,
    stderr: applied.stderr,
    result,
  };
}

test(
  "apply on a Workspace repository lands a test-support file, a copied check and its scripts line, an overlay manifest key and a root settings file at workspace paths with no conflict",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "workspace-upgrade-app",
      ["--front-door-package", "packages/demo"],
    );
    const shown = (path: string) => git(templateClone, "show", `HEAD:${path}`);
    const checkBundles =
      "bun packages/repository-checks/src/build-bundles.ts --check --quiet";
    const { sha: targetCommit } = commitIn(
      templateClone,
      "change template files a Workspace repository keeps",
      {
        "tests/support/quiet-test-output.ts": `${shown("tests/support/quiet-test-output.ts")}\nexport const upgradeProbe = "test-support";\n`,
        "generated-repository/scripts/build-bundles.ts": `${shown("generated-repository/scripts/build-bundles.ts")}\nexport const upgradeProbe = "copied check";\n`,
        "generated-repository/overlay/package.json": withKeys(
          shown("generated-repository/overlay/package.json"),
          {
            scripts: {
              ...Object(
                field(
                  JSON.parse(
                    shown("generated-repository/overlay/package.json"),
                  ),
                  "scripts",
                ),
              ),
              "check:bundles": checkBundles,
            },
          },
        ),
        "generated-repository/overlay/packages/test-support/package.json":
          withKeys(
            shown(
              "generated-repository/overlay/packages/test-support/package.json",
            ),
            { description: "Test support for this repository's packages" },
          ),
        "generated-repository/settings/tsconfig.base.json": withKeys(
          shown("generated-repository/settings/tsconfig.base.json"),
          {
            compilerOptions: {
              ...Object(
                field(
                  JSON.parse(
                    shown("generated-repository/settings/tsconfig.base.json"),
                  ),
                  "compilerOptions",
                ),
              ),
              forceConsistentCasingInFileNames: true,
            },
          },
        ),
      },
    );

    const applied = await applyNoCheck(repo, templateClone, targetCommit);
    const branch = String(field(applied.result, "branch"));
    const rows = changedRows(applied.result);
    expect({
      exitCode: applied.exitCode,
      stderr: applied.stderr,
      status: field(applied.result, "status"),
      conflicts: field(applied.result, "conflicts"),
      rows,
      rootSourceOrTests: rows.filter((row) =>
        /^\S+ \S+ (?:src|tests)\//.test(row),
      ),
    }).toEqual({
      exitCode: 0,
      stderr: "",
      status: "applied",
      conflicts: [],
      rows: [
        "already-applied template CODING_STANDARDS.md",
        "regenerate generated bun.lock",
        "take generated .template.json",
        "take shared package.json",
        "take shared packages/test-support/package.json",
        "take shared public-surface.json",
        "take shared tsconfig.base.json",
        "take template packages/repository-checks/src/build-bundles.ts",
        "take template packages/test-support/src/quiet-passing-tests.ts",
      ],
      rootSourceOrTests: [],
    });
    expect({
      testSupport: git(
        repo,
        "show",
        `${branch}:packages/test-support/src/quiet-passing-tests.ts`,
      ).endsWith('export const upgradeProbe = "test-support";'),
      copiedCheck: git(
        repo,
        "show",
        `${branch}:packages/repository-checks/src/build-bundles.ts`,
      ).endsWith('export const upgradeProbe = "copied check";'),
      scriptsLine: field(
        field(jsonAt(repo, branch, "package.json"), "scripts"),
        "check:bundles",
      ),
      manifestKey: field(
        jsonAt(repo, branch, "packages/test-support/package.json"),
        "description",
      ),
      settingsKey: field(
        field(jsonAt(repo, branch, "tsconfig.base.json"), "compilerOptions"),
        "forceConsistentCasingInFileNames",
      ),
    }).toEqual({
      testSupport: true,
      copiedCheck: true,
      scriptsLine: checkBundles,
      manifestKey: "Test support for this repository's packages",
      settingsKey: true,
    });
  },
  processWatchdog(4),
);

test(
  "apply on a Workspace repository merges a package package.json changed on both sides by key, keeps $TURBO_EXTENDS$ first in a package turbo.json changed on both sides, and regenerates bun.lock for the package change",
  async () => {
    const { templateClone } = cloneTemplateAtHead(folder);
    const shown = (path: string) => git(templateClone, "show", `HEAD:${path}`);
    const turboPath = `${FRONT_DOOR_OVERLAY}/turbo.json`;
    const { sha: baseCommit } = commitIn(
      templateClone,
      "give the Front door package test task outputs",
      {
        [turboPath]: withTestOutputs(shown(turboPath), [
          TURBO_EXTENDS,
          "dist/**",
        ]),
      },
    );
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "workspace-both-sides-app",
      ["--front-door-package", "packages/demo"],
    );
    const ours = (path: string) => readFileSync(join(repo, path), "utf8");
    commitIn(repo, "owner changes the Front door package settings", {
      "packages/demo/package.json": withKeys(
        ours("packages/demo/package.json"),
        {
          description: "The owner's command line",
        },
      ),
      "packages/demo/turbo.json": withTestOutputs(
        ours("packages/demo/turbo.json"),
        [TURBO_EXTENDS, "dist/**", "coverage/**"],
      ),
    });
    const { sha: targetCommit } = commitIn(
      templateClone,
      "template changes the Front door package settings",
      {
        [`${FRONT_DOOR_OVERLAY}/package.json`]: withKeys(
          shown(`${FRONT_DOOR_OVERLAY}/package.json`),
          { keywords: ["command-line"] },
        ),
        [turboPath]: withTestOutputs(shown(turboPath), [
          TURBO_EXTENDS,
          "dist/**",
          ".cache/**",
        ]),
      },
    );

    const applied = await applyNoCheck(repo, templateClone, targetCommit);
    const branch = String(field(applied.result, "branch"));
    expect({
      exitCode: applied.exitCode,
      stderr: applied.stderr,
      status: field(applied.result, "status"),
      conflicts: field(applied.result, "conflicts"),
      rows: changedRows(applied.result),
    }).toEqual({
      exitCode: 0,
      stderr: "",
      status: "applied",
      conflicts: [],
      rows: [
        "already-applied template CODING_STANDARDS.md",
        "merge shared packages/demo/package.json",
        "merge shared packages/demo/turbo.json",
        "regenerate generated bun.lock",
        "take generated .template.json",
      ],
    });
    const manifest = jsonAt(repo, branch, "packages/demo/package.json");
    expect({
      description: field(manifest, "description"),
      keywords: field(manifest, "keywords"),
      outputs: field(
        field(
          field(jsonAt(repo, branch, "packages/demo/turbo.json"), "tasks"),
          "test",
        ),
        "outputs",
      ),
    }).toEqual({
      description: "The owner's command line",
      keywords: ["command-line"],
      outputs: [TURBO_EXTENDS, "dist/**", "coverage/**", ".cache/**"],
    });
  },
  processWatchdog(4),
);
