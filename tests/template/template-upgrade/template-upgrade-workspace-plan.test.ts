import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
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
  "plan on a Workspace repository regenerates both trees with its Front door package, so template changes land at workspace paths with no conflict",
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
        "take packages/demo/src/commands.ts",
        "take packages/test-support/src/repository-root.ts",
      ],
    });
  },
  processWatchdog(4),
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
