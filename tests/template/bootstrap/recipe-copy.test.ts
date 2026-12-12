import { describe, expect, test } from "bun:test";
import { CHANGESET_FOLDER, KERNEL_RECIPE } from "../../../src/shared/recipe.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { copiedFiles } from "../../support/recipe-fixture.ts";

describe("the recipe", () => {
  test("it copies the Changesets config and README into .changeset and the gated-paths script into scripts", async () => {
    const files = await copiedFiles(ROOT, KERNEL_RECIPE);
    expect(
      files
        .filter((file) => file.startsWith(`${CHANGESET_FOLDER}/`))
        .toSorted(),
    ).toEqual([
      `${CHANGESET_FOLDER}/README.md`,
      `${CHANGESET_FOLDER}/config.json`,
    ]);
    expect(
      files.filter((file) => file.startsWith("scripts/")).toSorted(),
    ).toEqual(
      [
        "scripts/branch-changes.ts",
        "scripts/build-bundles.ts",
        "scripts/check-gated-paths.ts",
        "scripts/check-commit-labels.ts",
        "scripts/commit-labels/labels.ts",
        "scripts/check-recorded-health-sizes.ts",
        "scripts/check-test-counts.ts",
        "scripts/check-template-owned-paths.ts",
        "scripts/recorded-health-growth.ts",
        "scripts/recorded-hit-keys.ts",
        "scripts/recorded-hits-git.ts",
        "scripts/recorded-hits-json.ts",
        "scripts/fallow-health-at-base-settings.ts",
        "scripts/test-run.ts",
        "scripts/check-names.ts",
        "scripts/check-file-size.ts",
        "scripts/check-toolchain.ts",
        "scripts/mise-adapter.ts",
        "scripts/toolchain-diagnostics.ts",
        "scripts/toolchain-workflows.ts",
        "scripts/check-fallow-gate.ts",
        "scripts/check-test-only-exports.ts",
        "scripts/fallow-audit-report.ts",
        "scripts/fallow-entry-moves.ts",
        "scripts/fallow-process.ts",
        "scripts/check-standards-block.ts",
        "scripts/marked-block.ts",
        "scripts/glossary.ts",
        "scripts/glossary-map.ts",
        "scripts/repository-glossary.ts",
        "scripts/glossary-additions.ts",
        "scripts/glossary-ownership.ts",
        "scripts/name-words.ts",
        "scripts/name-moves.ts",
        "scripts/plain-words.ts",
        "scripts/public-surface.ts",
        "scripts/public-declarations.ts",
        "scripts/surface-match.ts",
        "scripts/staged-texts.ts",
        "scripts/package-lister.ts",
        "scripts/kernel-pin.ts",
        "scripts/repository.ts",
        "scripts/rewrites/expect-messages.ts",
        "scripts/repo-settings.ts",
        "scripts/repository-settings/fixture-file-seam.ts",
        "scripts/repository-settings/github-fixture-seam.ts",
        "scripts/repository-settings/github-seam.ts",
        "scripts/repository-settings/ruleset-read.ts",
        "scripts/repository-settings/ruleset-record.ts",
        "scripts/repository-settings/settings-apply.ts",
        "scripts/repository-settings/settings-definition.ts",
        "scripts/repository-settings/settings-drift.ts",
        "scripts/repository-settings/settings-read.ts",
        "scripts/repository-settings/settings-refusal.ts",
        "scripts/repository-settings/workflow-checks.ts",
        "scripts/git-environment.ts",
        "scripts/process-runner.ts",
      ].toSorted(),
    );
    expect(
      files.filter((file) => file.startsWith("recorded-hits/")).toSorted(),
    ).toEqual([
      "recorded-hits/eslint-suppressions.json",
      "recorded-hits/fallow-approvals.json",
      "recorded-hits/fallow-dead-code.json",
      "recorded-hits/fallow-duplicates.json",
      "recorded-hits/fallow-health.json",
      "recorded-hits/fallow-test-only-exports.json",
      "recorded-hits/file-size.json",
      "recorded-hits/names-check.json",
      "recorded-hits/unused-terms.json",
    ]);
  });
});
