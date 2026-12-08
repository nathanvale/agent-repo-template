import { expect, test } from "bun:test";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  createFixture,
  runScriptDirect,
} from "../../support/recorded-health-sizes-fixture.ts";

const DEAD_CODE_FILE = "recorded-hits/fallow-dead-code.json";
const HEALTH_FILE = "recorded-hits/fallow-health.json";
const APPROVALS_FILE = "recorded-hits/fallow-approvals.json";
const ESLINT_FILE = "recorded-hits/eslint-suppressions.json";

function jsonText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function withDeadCodeKey(baseText: string, key: string): string {
  const parsed = JSON.parse(baseText) as Record<string, unknown>;
  const existing = Array.isArray(parsed.boundary_call_violations)
    ? (parsed.boundary_call_violations as string[])
    : [];
  return jsonText({
    ...parsed,
    boundary_call_violations: [...existing, key],
  });
}

function withHealthKey(baseText: string, identity: string): string {
  const parsed = JSON.parse(baseText) as {
    identity_finding_counts: Record<
      string,
      Record<string, { count: number; approved?: string }>
    >;
  };
  parsed.identity_finding_counts[identity] = {
    complexity_moderate: { count: 1 },
  };
  return jsonText(parsed);
}

test(
  "every refusal kind prints its full cause, exact Repair, and ends with 'then run this check again.'",
  async () => {
    const { repo, recordedHits } = await createFixture();
    const { sha: baseSha } = commitIn(
      repo,
      "seed clean base for refusal text",
      {
        [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
        [ESLINT_FILE]: jsonText({
          "src/commands.ts": {
            "repository/no-foo": { count: 2, approved: "Ticket #1: base" },
          },
        }),
      },
    );

    const newKey = "boundary-call-violation:src/commands.ts:Bun.spawn";
    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "unapproved new key", {
      [DEAD_CODE_FILE]: withDeadCodeKey(
        recordedHits[DEAD_CODE_FILE] ?? "",
        newKey,
      ),
    });
    const newKeyResult = await runScriptDirect(repo, ["--base", baseSha]);
    expect(newKeyResult.exit).toBe(1);
    expect(newKeyResult.stderr).toBe(
      `${DEAD_CODE_FILE}: ${newKey} is new since ${baseSha}. Repair: fix the finding; if the hit moved, check git diff --find-renames --diff-filter=R ${baseSha} HEAD and re-key it by path substitution only; if it is new, add a Recorded-hit approval under "dead-code" in ${APPROVALS_FILE} as "${newKey}": { "ticket": <number>, "reason": "<why>", "owner": "<who>" }, then run this check again.\n`,
    );

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    git(repo, "rm", "--quiet", APPROVALS_FILE);
    commitIn(repo, "missing approvals file with new key", {
      [DEAD_CODE_FILE]: withDeadCodeKey(
        recordedHits[DEAD_CODE_FILE] ?? "",
        newKey,
      ),
    });
    const missingFileResult = await runScriptDirect(repo, ["--base", baseSha]);
    expect(missingFileResult.exit).toBe(1);
    expect(missingFileResult.stderr).toBe(
      `${APPROVALS_FILE} is absent while new recorded hits were added (dead-code: ${newKey}). Repair: add ${APPROVALS_FILE} with { "dead-code": {}, "dupes": {} } and a Recorded-hit approval ("<key>": { "ticket": <number>, "reason": "<why>", "owner": "<who>" }) for each key listed above, then run this check again.\n`,
    );

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "orphan approval", {
      [APPROVALS_FILE]: jsonText({
        "dead-code": {
          [newKey]: { ticket: 364, reason: "stale", owner: "nathan" },
        },
        dupes: {},
      }),
    });
    const orphanResult = await runScriptDirect(repo, ["--base", baseSha]);
    expect(orphanResult.exit).toBe(1);
    expect(orphanResult.stderr).toBe(
      `${APPROVALS_FILE}: dead-code approval "${newKey}" is an orphan because that key is not in the head recorded hits. Repair: remove "${newKey}" from ${APPROVALS_FILE}, then run this check again.\n`,
    );

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "empty owner shape error", {
      [DEAD_CODE_FILE]: withDeadCodeKey(
        recordedHits[DEAD_CODE_FILE] ?? "",
        newKey,
      ),
      [APPROVALS_FILE]: jsonText({
        "dead-code": {
          [newKey]: { ticket: 364, reason: "why", owner: "" },
        },
        dupes: {},
      }),
    });
    const shapeErrorResult = await runScriptDirect(repo, ["--base", baseSha]);
    expect(shapeErrorResult.exit).toBe(2);
    expect(shapeErrorResult.stderr).toBe(
      `check-recorded-health-sizes: ${APPROVALS_FILE} (head): approval for "${newKey}" field "owner" must be a non-empty string. Repair: fix each reported JSON or field error above, then run this check again.\n`,
    );

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "new unapproved health key", {
      [HEALTH_FILE]: withHealthKey(
        recordedHits[HEALTH_FILE] ?? "",
        "src/commands.ts\u0000addedFn",
      ),
    });
    const healthKeyResult = await runScriptDirect(repo, ["--base", baseSha]);
    expect(healthKeyResult.exit).toBe(1);
    expect(healthKeyResult.stderr).toBe(
      `${HEALTH_FILE}: identity_finding_counts src/commands.ts addedFn complexity_moderate is new since ${baseSha}. Repair: fix the finding, re-key it by path substitution if the file moved, or give its entry in ${HEALTH_FILE} a new "approved" field naming the ticket or pull request and its reason, then run this check again.\n`,
    );

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "grown eslint suppression", {
      [ESLINT_FILE]: jsonText({
        "src/commands.ts": {
          "repository/no-foo": { count: 3, approved: "Ticket #1: base" },
        },
      }),
    });
    const eslintResult = await runScriptDirect(repo, ["--base", baseSha]);
    expect(eslintResult.exit).toBe(1);
    expect(eslintResult.stderr).toBe(
      `${ESLINT_FILE}: src/commands.ts rule repository/no-foo suppression count grew from 2 at ${baseSha} to 3 at HEAD. Repair: fix the lint error to shrink the count to 2 or fewer, or make a reviewed change that gives its entry in ${ESLINT_FILE} a new "approved" field naming the ticket or pull request and its reason, then run this check again.\n`,
    );

    const usageResult = await runScriptDirect(repo, []);
    expect(usageResult.exit).toBe(2);
    expect(usageResult.stderr).toBe(
      "Usage: bun scripts/check-recorded-health-sizes.ts --base <revision> [--head <revision>] [--root <folder>] [--fallow <path>]. Repair: pass --base <revision>, then run this check again.\n",
    );

    const badBaseResult = await runScriptDirect(repo, [
      "--base",
      "no-such-revision-xyz",
    ]);
    expect(badBaseResult.exit).toBe(2);
    expect(badBaseResult.stderr).toMatch(
      /^check-recorded-health-sizes: git cannot resolve commit no-such-revision-xyz: .+\. Repair: fetch no-such-revision-xyz with full history, then run this check again\.\n$/,
    );

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "malformed health JSON", { [HEALTH_FILE]: "{bad json\n" });
    const badJsonResult = await runScriptDirect(repo, ["--base", baseSha]);
    expect(badJsonResult.exit).toBe(2);
    expect(badJsonResult.stderr).toMatch(
      /^check-recorded-health-sizes: recorded-hits\/fallow-health\.json at HEAD is not valid JSON: .+\. Repair: restore valid JSON, then run this check again\.\n$/,
    );

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "malformed health shape", {
      [HEALTH_FILE]: jsonText({ kind: "wrong" }),
    });
    const badShapeResult = await runScriptDirect(repo, ["--base", baseSha]);
    expect(badShapeResult.exit).toBe(2);
    expect(badShapeResult.stderr).toBe(
      `check-recorded-health-sizes: ${HEALTH_FILE} at HEAD is not { kind, finding_counts, identity_finding_counts, runtime_coverage_findings, target_keys, approved?, file_lines_categories? } as fallow health --baseline-mode identity --save-baseline writes it, so the recorded health sizes check cannot read it. Repair: restore that shape, then run this check again.\n`,
    );
  },
  processWatchdog(10),
);
