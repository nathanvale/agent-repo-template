import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  addedFallowIgnorePatterns,
  formatAddedFallowIgnorePatternLine,
  isStaleRecordedHitWeedFailure,
  onlyTemplateAddedIgnorePatternFindings,
} from "../../../src/template-upgrade/gates/fallow-ignore.ts";
import { bunInstallArgs } from "../../../src/template-upgrade/merge/json-format.ts";
import { readPendingSnapshots } from "../../../src/template-upgrade/recorded-hits/pending.ts";
import { templateUpgradeCommitMessage } from "../../../src/template-upgrade/worktree.ts";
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

test("addedFallowIgnorePatterns and templateUpgradeCommitMessage name each added entry in plain words", () => {
  const before = JSON.stringify({ ignorePatterns: ["dist/**"] });
  const after = JSON.stringify({
    ignorePatterns: ["dist/**", ".turbo/**", ".cache/**"],
  });
  expect(addedFallowIgnorePatterns(undefined, before)).toEqual(["dist/**"]);
  const added = addedFallowIgnorePatterns(before, after);
  expect(added).toEqual([".turbo/**", ".cache/**"]);
  expect(formatAddedFallowIgnorePatternLine(".turbo/**")).toBe(
    "adds `.turbo/**` to Fallow's skip list",
  );
  const commitBody = templateUpgradeCommitMessage(
    "1111111111111111111111111111111111111111",
    "2222222222222222222222222222222222222222",
    [],
    added,
  );
  expect(commitBody).toContain("- adds `.turbo/**` to Fallow's skip list");
  expect(commitBody).toContain("- adds `.cache/**` to Fallow's skip list");
  expect(bunInstallArgs(folder("install-args-"), [])).toEqual(["install"]);
  expect(
    bunInstallArgs(folder("install-args-exact-"), [
      {
        section: "devDependencies",
        packageName: "fallow",
        before: "3.51.0",
        after: "3.52.0",
      },
      {
        section: "devDependencies",
        packageName: "ranged-pkg",
        before: "1.0.0",
        after: "^1.2.0",
      },
      {
        section: "devDependencies",
        packageName: "tag-pkg",
        before: "1.0.0",
        after: "latest",
      },
      {
        section: "devDependencies",
        packageName: "removed-pkg",
        before: "1.0.0",
        after: null,
      },
      {
        section: "dependencies",
        packageName: "prod-pkg",
        before: "1.0.0",
        after: "2.0.0",
      },
      {
        section: "overrides",
        packageName: "override-pkg",
        before: "1.0.0",
        after: "2.0.0",
      },
    ]),
  ).toEqual(["install", "--minimum-release-age-excludes=fallow"]);
});

test("readPendingSnapshots migrates legacy recorded-hit keys and basenames", () => {
  const pendingDir = folder("pending-legacy-");
  mkdirSync(join(pendingDir, "files"), { recursive: true });
  writeFileSync(
    join(pendingDir, "files", "fallow-health-recorded-hits.json"),
    '{"kind":"health"}\n',
  );
  writeFileSync(
    join(pendingDir, "state.json"),
    `${JSON.stringify({
      targetCommit: "1111111111111111111111111111111111111111",
      action: "refresh-changed",
      files: { "fallow-health-recorded-hits.json": true },
    })}\n`,
  );
  const loaded = readPendingSnapshots(pendingDir);
  expect(loaded?.action).toBe("refresh-changed");
  expect(
    loaded?.snapshots.get("recorded-hits/fallow-health.json")?.toString(),
  ).toBe(Buffer.from('{"kind":"health"}\n').toString());
});

test("readPendingSnapshots refuses non-boolean presence values with a repair action", () => {
  const pendingDir = folder("pending-malformed-");
  mkdirSync(join(pendingDir, "files"), { recursive: true });
  writeFileSync(
    join(pendingDir, "state.json"),
    `${JSON.stringify({
      targetCommit: "1111111111111111111111111111111111111111",
      action: "refresh-changed",
      files: {
        "recorded-hits/fallow-dead-code.json": "true",
        "recorded-hits/fallow-health.json": false,
      },
    })}\n`,
  );
  expect(() => readPendingSnapshots(pendingDir)).toThrow(
    /non-boolean.*Repair:/u,
  );
});

test("onlyTemplateAddedIgnorePatternFindings admits only listed ignore-pattern findings", () => {
  const allowed = new Set([".turbo/**"]);
  const onlyAllowed = JSON.stringify({
    kind: "audit",
    verdict: "fail",
    summary: {
      dead_code_issues: 0,
      complexity_findings: 0,
      duplication_clone_groups: 0,
    },
    attribution: {
      dead_code_introduced: 0,
      complexity_introduced: 0,
      complexity_worsened: 0,
      duplication_introduced: 0,
      styling_introduced: 0,
    },
    diff_risk: {
      findings: [
        {
          rule: "weakened-tests",
          kind: "ignore-pattern",
          path: ".fallowrc.json",
          evidence: "ignorePatterns: + .turbo/**",
        },
      ],
    },
  });
  expect(onlyTemplateAddedIgnorePatternFindings(onlyAllowed, allowed)).toBe(
    true,
  );

  const unlisted = onlyAllowed.replace(".turbo/**", ".secret/**");
  expect(onlyTemplateAddedIgnorePatternFindings(unlisted, allowed)).toBe(false);

  const withUnusedExport = JSON.stringify({
    kind: "audit",
    verdict: "fail",
    summary: {
      dead_code_issues: 1,
      dead_code_has_errors: true,
      complexity_findings: 0,
      duplication_clone_groups: 0,
    },
    attribution: {
      dead_code_introduced: 0,
      complexity_introduced: 0,
      complexity_worsened: 0,
      duplication_introduced: 0,
      styling_introduced: 0,
    },
    dead_code: { total_issues: 1 },
    diff_risk: {
      findings: [
        {
          rule: "weakened-tests",
          kind: "ignore-pattern",
          path: ".fallowrc.json",
          evidence: "ignorePatterns: + .turbo/**",
        },
      ],
    },
  });
  expect(
    onlyTemplateAddedIgnorePatternFindings(withUnusedExport, allowed),
  ).toBe(false);

  const withComplexityFinding = JSON.stringify({
    kind: "audit",
    verdict: "fail",
    summary: {
      dead_code_issues: 0,
      dead_code_has_errors: false,
      complexity_findings: 0,
      duplication_clone_groups: 0,
    },
    complexity: {
      findings: [{ path: "src/index.ts", name: "busy" }],
    },
    diff_risk: {
      findings: [
        {
          rule: "weakened-tests",
          kind: "ignore-pattern",
          path: ".fallowrc.json",
          evidence: "ignorePatterns: + .turbo/**",
        },
      ],
    },
  });
  expect(
    onlyTemplateAddedIgnorePatternFindings(withComplexityFinding, allowed),
  ).toBe(false);

  const ruleDowngradeBefore = JSON.stringify({
    rules: { "weakened-tests": "error", "added-suppression": "error" },
  });
  const ruleDowngradeAfter = JSON.stringify({
    rules: { "weakened-tests": "off", "added-suppression": "off" },
  });
  expect(
    addedFallowIgnorePatterns(ruleDowngradeBefore, ruleDowngradeAfter),
  ).toEqual([]);
  const ruleSeverityFinding = JSON.stringify({
    kind: "audit",
    verdict: "fail",
    summary: {
      dead_code_issues: 0,
      dead_code_has_errors: false,
      complexity_findings: 0,
      duplication_clone_groups: 0,
    },
    diff_risk: {
      findings: [
        {
          rule: "weakened-tests",
          kind: "rule-severity",
          path: ".fallowrc.json",
          evidence: "weakened-tests: error -> off",
        },
      ],
    },
  });
  expect(
    onlyTemplateAddedIgnorePatternFindings(
      ruleSeverityFinding,
      new Set(["rule-severity: weakened-tests: error -> off"]),
    ),
  ).toBe(false);
});

test("isStaleRecordedHitWeedFailure recognises a prune-check failure after a silent Fallow pass and refuses a failed combined gate", () => {
  const wouldPrune = JSON.stringify({
    kind: "baselines-prune",
    files: [{ kind: "health", status: "would-prune" }],
  });
  const unchanged = JSON.stringify({
    kind: "baselines-prune",
    files: [{ kind: "health", status: "unchanged" }],
  });
  const combinedPass = JSON.stringify({
    kind: "combined",
    gate_outcomes: {
      "error-severity-findings": { status: "pass" },
      "duplication-findings": { status: "pass" },
      "health-findings": { status: "pass" },
    },
  });
  const combinedFail = JSON.stringify({
    kind: "combined",
    gate_outcomes: {
      "error-severity-findings": { status: "pass" },
      "duplication-findings": { status: "pass" },
      "health-findings": { status: "fail" },
    },
  });
  expect(isStaleRecordedHitWeedFailure(wouldPrune)).toBe(true);
  expect(isStaleRecordedHitWeedFailure(`${combinedPass}\n${wouldPrune}`)).toBe(
    true,
  );
  expect(isStaleRecordedHitWeedFailure(`${combinedFail}\n${wouldPrune}`)).toBe(
    false,
  );
  expect(isStaleRecordedHitWeedFailure(unchanged)).toBe(false);
});

test(
  "a Template upgrade that adds an ignorePatterns entry passes and names it in plain words",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "ignore-pattern-upgrade-repo",
    );
    const fallowPath = join(
      templateClone,
      "generated-repository/settings/.fallowrc.json",
    );
    const fallowText = readFileSync(fallowPath, "utf8");
    writeFileSync(
      fallowPath,
      fallowText.replace(
        '    "scripts/process-runner.ts",',
        '    "scripts/process-runner.ts",\n    ".turbo/**",',
      ),
    );
    git(
      templateClone,
      "add",
      "--",
      "generated-repository/settings/.fallowrc.json",
    );
    git(
      templateClone,
      "commit",
      "--quiet",
      "-m",
      "add .turbo/** to Fallow skip list",
    );
    const targetCommit = git(templateClone, "rev-parse", "HEAD");

    const env = templateUpgradeEnv();

    const planOut = captureStream(process.stdout);
    const planErr = captureStream(process.stderr);
    const planned = await invokeTemplateUpgradeMain(
      planOut,
      planErr,
      ["plan", "--repository", repository, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );
    expect(planned.exitCode, `${planned.stderr}${planned.stdout}`).toBe(0);
    expect(planned.stdout).toContain("adds `.turbo/**` to Fallow's skip list");

    const applyOut = captureStream(process.stdout);
    const applyErr = captureStream(process.stderr);
    const applied = await invokeTemplateUpgradeMain(
      applyOut,
      applyErr,
      ["apply", "--repository", repository, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );
    if (applied.exitCode !== 0)
      throw new Error(applied.stdout || applied.stderr);
    expect(applied.stdout).toContain("adds `.turbo/**` to Fallow's skip list");

    const branch = `template-upgrade/${baseCommit.slice(0, 7)}-${targetCommit.slice(0, 7)}`;
    const commitBody = git(repository, "log", "-1", "--format=%B", branch);
    expect(commitBody).toContain("- adds `.turbo/**` to Fallow's skip list");
  },
  processWatchdog(120_000),
);
