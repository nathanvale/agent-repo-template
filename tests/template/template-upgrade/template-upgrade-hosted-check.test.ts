import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isPlainRecord } from "../../../src/repository-settings/settings-definition.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git } from "../../support/git-fixture.ts";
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

const EXPECTED_REPAIR_ORACLE =
  "Repair: move the step into the package's test or build task, or into check:static.";

function updatePackageScripts(
  repository: string,
  mutate: (scripts: Record<string, string>) => void,
  message: string,
): void {
  const packagePath = join(repository, "package.json");
  const parsed: unknown = JSON.parse(readFileSync(packagePath, "utf8"));
  if (!isPlainRecord(parsed) || !isPlainRecord(parsed.scripts)) {
    throw new Error("expected package.json with scripts object");
  }
  const scripts: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed.scripts)) {
    if (typeof value === "string") {
      scripts[key] = value;
    }
  }
  mutate(scripts);
  parsed.scripts = scripts;
  writeFileSync(packagePath, `${JSON.stringify(parsed, null, 2)}\n`);
  git(repository, "add", "--", "package.json");
  git(repository, "commit", "--quiet", "-m", message);
}

function commitHostedCheckChange(templateClone: string): string {
  const workflowPath = join(
    templateClone,
    "generated-repository/hosted-check/ci.yml",
  );
  const text = readFileSync(workflowPath, "utf8");
  writeFileSync(workflowPath, `${text}# updated hosted check\n`);
  git(templateClone, "add", "--", "generated-repository/hosted-check/ci.yml");
  git(templateClone, "commit", "--quiet", "-m", "update hosted check workflow");
  return git(templateClone, "rev-parse", "HEAD");
}

function commitNonWorkflowTemplateChange(templateClone: string): string {
  const fallowPath = join(
    templateClone,
    "generated-repository/settings/.fallowrc.json",
  );
  const text = readFileSync(fallowPath, "utf8");
  writeFileSync(
    fallowPath,
    text.replace(
      '    "scripts/process-runner.ts",',
      '    "scripts/process-runner.ts",\n    ".cache-extra/**",',
    ),
  );
  git(
    templateClone,
    "add",
    "--",
    "generated-repository/settings/.fallowrc.json",
  );
  git(templateClone, "commit", "--quiet", "-m", "update fallow ignore list");
  return git(templateClone, "rev-parse", "HEAD");
}

async function runUpgradePlan(
  templateClone: string,
  repository: string,
  targetCommit: string,
  json = false,
): Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}> {
  const planOut = captureStream(process.stdout);
  const planErr = captureStream(process.stderr);
  const args = json
    ? ["plan", "--json", "--repository", repository, "--to", targetCommit]
    : ["plan", "--repository", repository, "--to", targetCommit];
  return invokeTemplateUpgradeMain(planOut, planErr, args, {
    templateRoot: templateClone,
    env: templateUpgradeEnv(),
  });
}

test(
  "upgrade plan names check steps the new hosted check will stop running with a Repair line",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "hosted-check-missing-step-repo",
    );
    updatePackageScripts(
      repository,
      (scripts) => {
        scripts.check = `${scripts.check ?? ""} && bun run smoke:node`;
        scripts["smoke:node"] = "bun --version";
      },
      "add smoke:node to check script",
    );
    const targetCommit = commitHostedCheckChange(templateClone);

    const planned = await runUpgradePlan(
      templateClone,
      repository,
      targetCommit,
    );
    expect(planned.exitCode, `${planned.stderr}${planned.stdout}`).toBe(0);
    expect(planned.stdout).toContain(
      "Hosted check will stop running these check steps:",
    );
    expect(planned.stdout).toContain(
      "  - smoke:node: not run by the new Hosted check (.github/workflows/ci.yml runs check:static, check:branch and turbo run build test).",
    );
    expect(planned.stdout).toContain(EXPECTED_REPAIR_ORACLE);

    const plannedJson = await runUpgradePlan(
      templateClone,
      repository,
      targetCommit,
      true,
    );
    expect(
      plannedJson.exitCode,
      `${plannedJson.stderr}${plannedJson.stdout}`,
    ).toBe(0);
    const payload: unknown = JSON.parse(plannedJson.stdout);
    if (!isPlainRecord(payload)) {
      throw new Error("expected JSON object from upgrade plan --json");
    }
    expect(payload.hostedCheckMissingSteps).toEqual(["smoke:node"]);
  },
  processWatchdog(4),
);

test(
  "upgrade plan emits no missing-step line when the extra step already sits inside test or check:static",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const targetCommit = commitHostedCheckChange(templateClone);

    const insideTestRepo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "hosted-check-inside-test-repo",
    );
    updatePackageScripts(
      insideTestRepo,
      (scripts) => {
        scripts.test = `${scripts.test ?? ""} && bun run smoke:node`;
        scripts.check = `${scripts.check ?? ""} && bun run smoke:node`;
        scripts["smoke:node"] = "bun --version";
      },
      "run smoke:node inside test",
    );
    const testPlanned = await runUpgradePlan(
      templateClone,
      insideTestRepo,
      targetCommit,
    );
    expect(
      testPlanned.exitCode,
      `${testPlanned.stderr}${testPlanned.stdout}`,
    ).toBe(0);
    expect(testPlanned.stdout).not.toContain("smoke:node");
    expect(testPlanned.stdout).not.toContain(EXPECTED_REPAIR_ORACLE);

    const insideStaticRepo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "hosted-check-inside-static-repo",
    );
    updatePackageScripts(
      insideStaticRepo,
      (scripts) => {
        scripts["check:static"] =
          `${scripts["check:static"] ?? ""} && bun run smoke:node`;
        scripts.check = `${scripts.check ?? ""} && bun run smoke:node`;
        scripts["smoke:node"] = "bun --version";
      },
      "run smoke:node inside check:static",
    );
    const staticPlanned = await runUpgradePlan(
      templateClone,
      insideStaticRepo,
      targetCommit,
    );
    expect(
      staticPlanned.exitCode,
      `${staticPlanned.stderr}${staticPlanned.stdout}`,
    ).toBe(0);
    expect(staticPlanned.stdout).not.toContain("smoke:node");
    expect(staticPlanned.stdout).not.toContain(EXPECTED_REPAIR_ORACLE);
  },
  processWatchdog(4),
);

test(
  "upgrade plan emits no missing-step line when the upgrade does not change the hosted check workflow",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "hosted-check-unchanged-repo",
    );
    updatePackageScripts(
      repository,
      (scripts) => {
        scripts.check = `${scripts.check ?? ""} && bun run smoke:node`;
        scripts["smoke:node"] = "bun --version";
      },
      "add smoke:node to check script",
    );
    const targetCommit = commitNonWorkflowTemplateChange(templateClone);

    const planned = await runUpgradePlan(
      templateClone,
      repository,
      targetCommit,
    );
    expect(planned.exitCode, `${planned.stderr}${planned.stdout}`).toBe(0);
    expect(planned.stdout).not.toContain("smoke:node");
    expect(planned.stdout).not.toContain(EXPECTED_REPAIR_ORACLE);
  },
  processWatchdog(4),
);

test(
  "upgrade plan reports an undetermined bun segment with a Repair line",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "hosted-check-undetermined-step-repo",
    );
    updatePackageScripts(
      repository,
      (scripts) => {
        scripts.check = `${scripts.check ?? ""} && bun run $EXTRA_STEP`;
      },
      "add undetermined bun step to check script",
    );
    const targetCommit = commitHostedCheckChange(templateClone);

    const planned = await runUpgradePlan(
      templateClone,
      repository,
      targetCommit,
    );
    expect(planned.exitCode, `${planned.stderr}${planned.stdout}`).toBe(0);
    expect(planned.stdout).toContain("  - undetermined (bun run $EXTRA_STEP):");
    expect(planned.stdout).toContain(EXPECTED_REPAIR_ORACLE);
  },
  processWatchdog(4),
);
