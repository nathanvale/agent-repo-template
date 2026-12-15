import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { invoke, requireSuccess } from "../../support/bootstrap-cli-fixture.ts";
import { generatedRepositoryOnce } from "../../support/generated-lint.ts";
import { linkTemplatePackagesAndKernel } from "../../support/kernel-sibling.ts";
import {
  refusalLine,
  runFromDeletedFolder,
  runWithUnreadableArguments,
  unreadableArgumentsCause,
} from "../../support/refusal-entry-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

setDefaultTimeout(180_000);

const singleLayout = generatedRepositoryOnce("refusal-entry-single-");
const workspaceFolder = testFolder("refusal-entry-workspace-");
afterAll(() => rmSync(workspaceFolder, { recursive: true }));
let workspace: Promise<string> | undefined;

async function bootstrappedWorkspace(): Promise<string> {
  const destination = join(workspaceFolder, "repository");
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/spec",
      "--front-door-package",
      "packages/demo",
      "--json",
    ),
    "bootstrap",
  );
  linkTemplatePackagesAndKernel(destination);
  return destination;
}

function workspaceLayout(): Promise<string> {
  workspace ??= bootstrappedWorkspace();
  return workspace;
}

const singleLayoutEntries = [
  ["scripts/check-fallow.ts", "quality:fallow"],
  ["scripts/check-fallow-gate.ts", "quality:fallow:gate"],
  ["scripts/check-test-only-exports.ts", "quality:fallow:test-only-exports"],
  ["scripts/check-recorded-health-sizes.ts", "check-recorded-health-sizes"],
  ["scripts/check-commit-labels.ts", "check:commit-labels"],
  ["scripts/check-gated-paths.ts", "check:changesets"],
  ["scripts/check-test-counts.ts", "check:test-counts"],
  ["scripts/check-template-owned-paths.ts", "check:template-owned-paths"],
  ["scripts/build-bundles.ts", "build-bundles"],
  ["scripts/rewrites/expect-messages.ts", "lint:expect-messages"],
  ["scripts/check-names.ts", "check:names"],
  ["scripts/check-toolchain.ts", "check:toolchain"],
  ["scripts/test-run.ts", "test-run"],
] as const;

const workspaceLayoutEntries = [
  ["packages/test-support/src/test-run.ts", "test-run"],
  ["packages/repository-checks/src/build-bundles.ts", "build-bundles"],
  ["scripts/check-test-counts.ts", "check:test-counts"],
] as const;

test.each(singleLayoutEntries)(
  "in a generated repository, %s prints its cause and a Repair when its working folder is gone",
  async (entry, check) => {
    const ran = await runFromDeletedFolder(join(await singleLayout(), entry));
    expect(ran.exit, ran.stderr).not.toBe(0);
    expect(ran.stderr).toMatch(refusalLine(check));
    expect(ran.stderr).toContain("ENOENT");
  },
);

test("in a generated repository, scripts/repo-settings.ts prints its cause and a Repair when reading its arguments throws", async () => {
  const ran = await runWithUnreadableArguments(
    join(await singleLayout(), "scripts/repo-settings.ts"),
  );
  expect(ran.exit, ran.stderr).toBe(1);
  expect(ran.stderr).toMatch(refusalLine("repo-settings"));
  expect(ran.stderr).toContain(unreadableArgumentsCause);
});

test.each(workspaceLayoutEntries)(
  "in a generated Workspace repository, %s prints its cause and a Repair when its working folder is gone",
  async (entry, check) => {
    const ran = await runFromDeletedFolder(
      join(await workspaceLayout(), entry),
    );
    expect(ran.exit, ran.stderr).not.toBe(0);
    expect(ran.stderr).toMatch(refusalLine(check));
    expect(ran.stderr).toContain("ENOENT");
  },
);
