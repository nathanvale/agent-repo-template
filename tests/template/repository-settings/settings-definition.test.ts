import { expect, test } from "bun:test";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type SettingsSeam } from "../../../src/repository-settings/github-seam.ts";
import { planRepositorySettings } from "../../../src/repository-settings/settings-apply.ts";
import { SETTINGS_DEFINITION_FILE } from "../../../src/repository-settings/settings-definition.ts";
import { workflowChecks } from "../../../src/repository-settings/workflow-checks.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const templateSlug = {
  repositoryOwner: "nathanvale",
  name: "agent-repo-template",
};

test("workflowChecks and plan refuse unresolved GitHub Actions expressions in job names", async () => {
  expect(() =>
    workflowChecks(
      [
        "jobs:",
        "  test:",
        "    name: Test (${{ github.event_name }})",
        "    runs-on: ubuntu-latest",
      ].join("\n"),
    ),
  ).toThrow(/job "test".*unresolved GitHub Actions expression.*Repair:/i);

  expect(() =>
    workflowChecks(
      [
        "jobs:",
        "  lint:",
        "    name: Lint (${{ github.event_name }})",
        "    strategy:",
        "      fail-fast: false",
        "    runs-on: ubuntu-latest",
      ].join("\n"),
    ),
  ).toThrow(/job "lint".*unresolved GitHub Actions expression.*Repair:/i);

  expect(() =>
    workflowChecks(
      [
        "jobs:",
        "  matrix_non_direct:",
        "    name: Test (${{ matrix.os }} - ${{ github.event_name }})",
        "    strategy:",
        "      matrix:",
        "        os: [ubuntu-latest]",
      ].join("\n"),
    ),
  ).toThrow(
    /job "matrix_non_direct".*unresolved GitHub Actions expression.*Repair:/i,
  );

  expect(() =>
    workflowChecks(
      [
        "jobs:",
        "  matrix_fallback:",
        "    name: Test (${{ matrix.os || 'ubuntu' }})",
        "    strategy:",
        "      matrix:",
        "        os: [ubuntu-latest]",
      ].join("\n"),
    ),
  ).toThrow(
    /job "matrix_fallback".*unresolved GitHub Actions expression.*Repair:/i,
  );

  expect(
    workflowChecks(
      [
        "jobs:",
        "  matrix_direct:",
        "    name: Test (${{ matrix.os }})",
        "    strategy:",
        "      matrix:",
        "        os: [ubuntu-latest, macos-latest]",
      ].join("\n"),
    ),
  ).toEqual(["Test (macos-latest)", "Test (ubuntu-latest)"]);

  const badRoot = folder("unresolved-job-expr-");
  cpSync(
    join(ROOT, SETTINGS_DEFINITION_FILE),
    join(badRoot, SETTINGS_DEFINITION_FILE),
  );
  mkdirSync(join(badRoot, ".github", "workflows"), { recursive: true });
  writeFileSync(
    join(badRoot, ".github", "workflows", "ci.yml"),
    [
      "jobs:",
      "  verify:",
      "    name: Verify (${{ github.event_name }})",
      "    runs-on: ubuntu-latest",
    ].join("\n"),
  );

  let called = false;
  const unusedSeam: SettingsSeam = {
    request: async () => {
      called = true;
      await Promise.resolve();
      return { status: 200, body: {} };
    },
  };
  const planned = await planRepositorySettings(
    badRoot,
    unusedSeam,
    templateSlug,
  );
  expect(called).toBe(false);
  expect(planned.ok).toBe(false);
  if (planned.ok) return;
  expect(planned.kind).toBe("invalid-definition");
  expect(planned.message).toContain('job "verify"');
  expect(planned.message).toContain("Repair:");
});
