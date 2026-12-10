import { expect, test } from "bun:test";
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

type PlanRow = { readonly path: string; readonly outcome: string };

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
    expect(planned.exitCode).toBe(0);
    const payload = JSON.parse(planned.stdout) as {
      readonly status: string;
      readonly conflicts: readonly string[];
      readonly rows: readonly PlanRow[];
    };
    expect({ status: payload.status, conflicts: payload.conflicts }).toEqual({
      status: "planned",
      conflicts: [],
    });
    expect(
      payload.rows
        .filter((row) => row.outcome !== "untouched")
        .map((row) => `${row.outcome} ${row.path}`)
        .toSorted(),
    ).toEqual([
      "already-applied CODING_STANDARDS.md",
      "take .template.json",
      "take packages/demo/src/commands.ts",
      "take packages/test-support/src/repository-root.ts",
    ]);
  },
  processWatchdog(4),
);
