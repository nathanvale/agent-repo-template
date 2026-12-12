import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { templateUpgradeInstallArguments } from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git, gitOutput } from "../../support/git-fixture.ts";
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

function field(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function planRows(stdout: string): string[] {
  const rows = field(JSON.parse(stdout), "rows");
  return (Array.isArray(rows) ? rows : [])
    .map((row: unknown) => ({
      outcome: String(field(row, "outcome")),
      path: String(field(row, "path")),
    }))
    .filter((row) => row.outcome !== "untouched")
    .map((row) => `${row.outcome} ${row.path}`)
    .toSorted();
}

test(
  "plan on a Workspace repository regenerates both trees with its Front door package, so template changes land at workspace paths with no conflict and the Front door package's starting copies keep the repository label",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "workspace-plan-app",
      ["--front-door-package", "packages/demo"],
    );
    const { sha: targetCommit } = commitIn(
      templateClone,
      "change a mapped file and an Overlay file",
      {
        "generated-repository/application/src/commands.ts": `${git(templateClone, "show", "HEAD:generated-repository/application/src/commands.ts")}\nexport const planProbe = "changed";\n`,
        "generated-repository/overlay/packages/test-support/src/repository-root.ts": `${git(templateClone, "show", "HEAD:generated-repository/overlay/packages/test-support/src/repository-root.ts")}\nexport const planProbe = "changed";\n`,
      },
    );
    const planned = await invokeTemplateUpgradeMain(
      captureStream(process.stdout),
      captureStream(process.stderr),
      ["plan", "--repository", repo, "--to", targetCommit, "--json"],
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    expect({
      exitCode: planned.exitCode,
      stderr: planned.stderr,
      status: field(JSON.parse(planned.stdout), "status"),
      conflicts: field(JSON.parse(planned.stdout), "conflicts"),
      rows: planRows(planned.stdout),
    }).toEqual({
      exitCode: 0,
      stderr: "",
      status: "planned",
      conflicts: [],
      rows: [
        "already-applied CODING_STANDARDS.md",
        "take .template.json",
        "take packages/test-support/src/repository-root.ts",
        "take public-surface.json",
        "template-copy-changed packages/demo/src/commands.ts",
      ],
    });
  },
  processWatchdog(4),
);

test(
  "plan and apply on a Workspace repository report a Workspace package's new devDependency, so bun install excludes it from the release-age wait",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "workspace-dependency-app",
      ["--front-door-package", "packages/demo"],
    );
    const manifest =
      "generated-repository/overlay/packages/test-support/package.json";
    const { sha: targetCommit } = commitIn(
      templateClone,
      "add a devDependency to a Workspace package",
      {
        [manifest]: `${JSON.stringify(
          {
            ...Object(
              JSON.parse(git(templateClone, "show", `HEAD:${manifest}`)),
            ),
            devDependencies: { "is-odd": "3.0.1" },
          },
          null,
          2,
        )}\n`,
      },
    );
    const run = (args: string[]) =>
      invokeTemplateUpgradeMain(
        captureStream(process.stdout),
        captureStream(process.stderr),
        args,
        { templateRoot: templateClone, env: templateUpgradeEnv() },
      );
    const planned = await run([
      "plan",
      "--repository",
      repo,
      "--to",
      targetCommit,
      "--json",
    ]);
    const applied = await run(applyNoCheckJsonArgs(repo, targetCommit));
    const plannedChanges = field(
      JSON.parse(planned.stdout),
      "dependencyChanges",
    );
    const appliedChanges = field(
      JSON.parse(applied.stdout),
      "dependencyChanges",
    );
    expect({
      exitCodes: [planned.exitCode, applied.exitCode],
      stderr: `${planned.stderr}${applied.stderr}`,
      plannedChanges,
      appliedChanges,
      installArguments: templateUpgradeInstallArguments(
        folder("workspace-install-arguments-"),
        Array.isArray(appliedChanges) ? appliedChanges : [],
      ),
    }).toEqual({
      exitCodes: [0, 0],
      stderr: "",
      plannedChanges: [
        {
          section: "devDependencies",
          packageName: "is-odd",
          before: null,
          after: "3.0.1",
        },
      ],
      appliedChanges: [
        {
          section: "devDependencies",
          packageName: "is-odd",
          before: null,
          after: "3.0.1",
        },
      ],
      installArguments: ["install", "--minimum-release-age-excludes=is-odd"],
    });
  },
  processWatchdog(6),
);

test(
  "plan refuses a stamp whose layout is not a workspace layout with a valid Front door package, naming the stamp",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "broken-layout-app",
      ["--front-door-package", "packages/demo"],
    );
    const stamp: unknown = JSON.parse(
      readFileSync(join(repo, ".template.json"), "utf8"),
    );
    commitIn(repo, "lose the stamp's Front door package", {
      ".template.json": `${JSON.stringify({ ...Object(stamp), layout: { kind: "workspace" } }, null, 2)}\n`,
    });
    const planned = await invokeTemplateUpgradeMain(
      captureStream(process.stdout),
      captureStream(process.stderr),
      ["plan", "--repository", repo, "--to", baseCommit, "--json"],
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    const error = field(JSON.parse(planned.stderr), "error");
    expect({
      exitCode: planned.exitCode,
      code: field(error, "code"),
      message: field(error, "message"),
    }).toEqual({
      exitCode: 2,
      code: "stamp_invalid",
      message:
        'HEAD:.template.json has an invalid layout: layout is not {"kind": "workspace", "frontDoorPackage": "packages/NAME"}',
    });
  },
  processWatchdog(2),
);

test(
  "plan refuses a stamp whose layout kind is not workspace, even beside a valid Front door package, naming the stamp",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "wrong-kind-app",
      ["--front-door-package", "packages/demo"],
    );
    const stamp: unknown = JSON.parse(
      readFileSync(join(repo, ".template.json"), "utf8"),
    );
    commitIn(repo, "give the stamp's layout another kind", {
      ".template.json": `${JSON.stringify({ ...Object(stamp), layout: { kind: "one-package", frontDoorPackage: "packages/demo" } }, null, 2)}\n`,
    });
    const planned = await invokeTemplateUpgradeMain(
      captureStream(process.stdout),
      captureStream(process.stderr),
      ["plan", "--repository", repo, "--to", baseCommit, "--json"],
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    const error = field(JSON.parse(planned.stderr || "{}"), "error");
    expect({
      exitCode: planned.exitCode,
      code: field(error, "code"),
      message: field(error, "message"),
    }).toEqual({
      exitCode: 2,
      code: "stamp_invalid",
      message:
        'HEAD:.template.json has an invalid layout: layout is not {"kind": "workspace", "frontDoorPackage": "packages/NAME"}',
    });
  },
  processWatchdog(2),
);

function stampWith(repo: string, fields: Record<string, unknown>): string {
  const stamp: unknown = JSON.parse(
    readFileSync(join(repo, ".template.json"), "utf8"),
  );
  return `${JSON.stringify({ ...Object(stamp), ...fields }, null, 2)}\n`;
}

function repositoryState(repo: string) {
  return {
    worktrees: gitOutput(repo, "worktree", "list", "--porcelain")
      .split("\n")
      .filter((line) => line.startsWith("worktree ")).length,
    branches: gitOutput(repo, "branch", "--format=%(refname:short)").trim(),
    status: gitOutput(repo, "status", "--porcelain", "--ignored=no"),
    worktreesFolder: existsSync(join(repo, ".worktrees")),
  };
}

test(
  "apply refuses a stamp whose Front door package is ../x before any write",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "outside-folder-app",
      ["--front-door-package", "packages/demo"],
    );
    commitIn(repo, "plant a stamp folder outside packages", {
      ".template.json": stampWith(repo, {
        layout: { kind: "workspace", frontDoorPackage: "../x" },
      }),
    });
    const { sha: targetCommit } = commitIn(
      templateClone,
      "a template change to upgrade to",
      {
        "generated-repository/overlay/packages/test-support/src/repository-root.ts": `${git(templateClone, "show", "HEAD:generated-repository/overlay/packages/test-support/src/repository-root.ts")}\nexport const planProbe = "changed";\n`,
      },
    );
    const before = repositoryState(repo);
    const applied = await invokeTemplateUpgradeMain(
      captureStream(process.stdout),
      captureStream(process.stderr),
      [
        "apply",
        "--repository",
        repo,
        "--to",
        targetCommit,
        "--no-check",
        "--json",
      ],
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    const error = field(JSON.parse(applied.stderr || "{}"), "error");
    expect({
      exitCode: applied.exitCode,
      stdout: applied.stdout,
      code: field(error, "code"),
      message: field(error, "message"),
      after: repositoryState(repo),
    }).toEqual({
      exitCode: 2,
      stdout: "",
      code: "stamp_invalid",
      message:
        'HEAD:.template.json has an invalid layout: --front-door-package "../x" is not under packages/',
      after: before,
    });
    expect(before).toEqual({
      worktrees: 1,
      branches: "main",
      status: "",
      worktreesFolder: false,
    });
  },
  processWatchdog(2),
);

test(
  "plan names --front-door-package in regeneration_failed when the base commit's Bootstrap does not accept it",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "early-base-app",
      ["--front-door-package", "packages/demo"],
    );
    const optionCommit = git(
      templateClone,
      "log",
      "--diff-filter=A",
      "--format=%H",
      "--",
      "src/shared/layout.ts",
    )
      .split("\n")
      .at(-1);
    const earlyBase = git(templateClone, "rev-parse", `${optionCommit}^`);
    commitIn(repo, "record a base commit from before the option", {
      ".template.json": stampWith(repo, { templateRevision: earlyBase }),
    });
    const planned = await invokeTemplateUpgradeMain(
      captureStream(process.stdout),
      captureStream(process.stderr),
      ["plan", "--repository", repo, "--to", baseCommit, "--json"],
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    const error = field(JSON.parse(planned.stderr || "{}"), "error");
    expect({
      exitCode: planned.exitCode,
      code: field(error, "code"),
      message: field(error, "message"),
      repair: field(error, "repair"),
    }).toEqual({
      exitCode: 1,
      code: "regeneration_failed",
      message: `old bootstrap at ${earlyBase.slice(0, 7)} does not accept --front-door-package, so it cannot regenerate this Workspace repository`,
      repair:
        "record in .template.json the templateRevision of a template commit whose Bootstrap accepts --front-door-package, such as the commit a fresh Workspace Bootstrap was made from, then rerun",
    });
  },
  processWatchdog(2),
);
