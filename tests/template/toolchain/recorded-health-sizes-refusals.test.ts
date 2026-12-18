import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { commitIn, git, gitEnv, inherited } from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import {
  createFixture,
  runScriptDirect,
} from "../../support/recorded-health-sizes-fixture.ts";

const DEAD_CODE_FILE = "recorded-hits/fallow-dead-code.json";
const HEALTH_FILE = "recorded-hits/fallow-health.json";
const APPROVALS_FILE = "recorded-hits/fallow-approvals.json";
const ESLINT_FILE = "recorded-hits/eslint-suppressions.json";
const DOCS_URL =
  "https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-recorded-health-sizes.md";
const DOCS_PATTERN = DOCS_URL.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
const FALLOW_BIN = join(ROOT, "node_modules/.bin/fallow");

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
    const { sha: approvedBaseSha } = commitIn(
      repo,
      "seed approved key for removal test",
      {
        [DEAD_CODE_FILE]: withDeadCodeKey(
          recordedHits[DEAD_CODE_FILE] ?? "",
          newKey,
        ),
        [APPROVALS_FILE]: jsonText({
          "dead-code": {
            [newKey]: { ticket: 364, reason: "kept hit", owner: "nathan" },
          },
          dupes: {},
        }),
      },
    );
    commitIn(repo, "remove approval while keeping key", {
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });
    const removedApprovalResult = await runScriptDirect(repo, [
      "--base",
      approvedBaseSha,
    ]);
    expect(removedApprovalResult.exit).toBe(1);
    expect(removedApprovalResult.stderr).toBe(
      `${APPROVALS_FILE}: dead-code approval "${newKey}" was removed while its recorded hit is still present. Repair: restore the Recorded-hit approval for "${newKey}" under "dead-code" in ${APPROVALS_FILE}, or fix the finding and remove its key from ${DEAD_CODE_FILE}, then run this check again.\n`,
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
      `check-recorded-health-sizes: ${APPROVALS_FILE} (head): approval for "${newKey}" field "owner" must be a non-empty string. Repair: fix each reported JSON or field error above, then run this check again. (${DOCS_URL})\n`,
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
      new RegExp(
        `^check-recorded-health-sizes: git cannot resolve commit no-such-revision-xyz: .+\\. Repair: fetch no-such-revision-xyz with full history, then run this check again\\. \\(${DOCS_PATTERN}\\)\\n$`,
      ),
    );

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "malformed health JSON", { [HEALTH_FILE]: "{bad json\n" });
    const badJsonResult = await runScriptDirect(repo, ["--base", baseSha]);
    expect(badJsonResult.exit).toBe(2);
    expect(badJsonResult.stderr).toMatch(
      new RegExp(
        `^check-recorded-health-sizes: recorded-hits/fallow-health\\.json at HEAD is not valid JSON: .+\\. Repair: restore valid JSON, then run this check again\\. \\(${DOCS_PATTERN}\\)\\n$`,
      ),
    );

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "malformed health shape", {
      [HEALTH_FILE]: jsonText({ kind: "wrong" }),
    });
    const badShapeResult = await runScriptDirect(repo, ["--base", baseSha]);
    expect(badShapeResult.exit).toBe(2);
    expect(badShapeResult.stderr).toBe(
      `check-recorded-health-sizes: ${HEALTH_FILE} at HEAD is not { kind, finding_counts, identity_finding_counts, runtime_coverage_findings, target_keys, approved?, file_lines_categories? } as fallow health --baseline-mode identity --save-baseline writes it, so the recorded health sizes check cannot read it. Repair: restore that shape, then run this check again. (${DOCS_URL})\n`,
    );

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    writeFileSync(
      join(repo, DEAD_CODE_FILE),
      Buffer.concat([
        Buffer.from('{"kind":"dead-code","boundary_call_violations":["bad'),
        Buffer.from([0xff]),
        Buffer.from('"]}\n'),
      ]),
    );
    git(repo, "add", DEAD_CODE_FILE);
    git(repo, "commit", "-q", "-m", "invalid utf-8 byte in dead-code file");
    const badUtf8Result = await runScriptDirect(repo, ["--base", baseSha]);
    expect(badUtf8Result.exit).toBe(2);
    expect(badUtf8Result.stderr).toMatch(
      new RegExp(
        `^check-recorded-health-sizes: recorded-hits/fallow-dead-code\\.json at HEAD is not valid UTF-8: .+\\. Repair: commit recorded-hits/fallow-dead-code\\.json as valid UTF-8, then run this check again\\. \\(${DOCS_PATTERN}\\)\\n$`,
      ),
    );
  },
  processWatchdog(10),
);

test(
  "finding_counts and identity_finding_counts compare keys rather than counts",
  async () => {
    const { repo, baseSha, recordedHits } = await createFixture();
    const parsedBase = JSON.parse(recordedHits[HEALTH_FILE] ?? "") as {
      finding_counts: Record<
        string,
        Record<string, { count: number; approved?: string }>
      >;
      identity_finding_counts: Record<
        string,
        Record<string, { count: number; approved?: string }>
      >;
    };
    const [existingPath = ""] = Object.keys(parsedBase.finding_counts);
    const [existingKind = ""] = Object.keys(
      parsedBase.finding_counts[existingPath] ?? {},
    );
    expect(existingPath).not.toBe("");
    expect(existingKind).not.toBe("");

    const grownFindingCounts = structuredClone(parsedBase);
    const existingFindingEntry =
      grownFindingCounts.finding_counts[existingPath]?.[existingKind];
    if (existingFindingEntry !== undefined) existingFindingEntry.count += 1;
    const [existingIdentity = ""] = Object.keys(
      grownFindingCounts.identity_finding_counts,
    );
    const [existingIdKind = ""] = Object.keys(
      grownFindingCounts.identity_finding_counts[existingIdentity] ?? {},
    );
    const existingIdEntry =
      grownFindingCounts.identity_finding_counts[existingIdentity]?.[
        existingIdKind
      ];
    if (existingIdEntry !== undefined) existingIdEntry.count += 1;

    commitIn(repo, "grow existing finding_counts and identity_finding_counts", {
      [HEALTH_FILE]: jsonText(grownFindingCounts),
    });
    expect(await runScriptDirect(repo, ["--base", baseSha])).toMatchObject({
      exit: 0,
      stderr: "",
    });

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    const addedFindingCount = structuredClone(parsedBase);
    addedFindingCount.finding_counts["src/added-health.ts"] = {
      complexity_moderate: { count: 1 },
    };
    commitIn(repo, "new unapproved finding_counts path and kind", {
      [HEALTH_FILE]: jsonText(addedFindingCount),
    });
    const refused = await runScriptDirect(repo, ["--base", baseSha]);
    expect(refused.exit).toBe(1);
    expect(refused.stderr).toContain("finding_counts");
    expect(refused.stderr).toContain("src/added-health.ts");
    expect(refused.stderr).toContain("Repair:");
  },
  processWatchdog(10),
);

test(
  "duplicate-export rename that flips path sort order passes when re-recorded by real Fallow",
  async () => {
    const { repo } = await createFixture();
    commitIn(repo, "seed duplicate-export pair", {
      ".fallowrc.json": jsonText({
        entry: ["src/cli.ts"],
        rules: { "duplicate-exports": "warn" },
      }),
      "src/alpha.ts": "export const shared = 1;\n",
      "src/middle.ts": "export const shared = 2;\n",
      "src/cli.ts":
        'import { shared as a } from "./alpha.ts";\nimport { shared as b } from "./middle.ts";\nexport function main(): number {\n  return a + b;\n}\nmain();\n',
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });
    const recordDeadCode = () =>
      spawnBounded(
        [
          FALLOW_BIN,
          "--root",
          repo,
          "--quiet",
          "--save-baseline",
          join(repo, DEAD_CODE_FILE),
        ],
        { cwd: repo, env: { ...inherited(), ...gitEnv }, processGroup: true },
      );
    await recordDeadCode();
    git(repo, "add", DEAD_CODE_FILE);
    git(repo, "commit", "-q", "-m", "record base duplicate-export");
    const baseSha = git(repo, "rev-parse", "HEAD");
    const baseText = git(repo, "show", `${baseSha}:${DEAD_CODE_FILE}`);
    expect(baseText).toContain(
      "duplicate-export:shared:src/alpha.ts|src/middle.ts",
    );

    git(repo, "mv", "src/alpha.ts", "src/zebra.ts");
    commitIn(repo, "rename alpha to zebra", {
      "src/cli.ts":
        'import { shared as a } from "./zebra.ts";\nimport { shared as b } from "./middle.ts";\nexport function main(): number {\n  return a + b;\n}\nmain();\n',
    });
    await recordDeadCode();
    git(repo, "add", DEAD_CODE_FILE);
    git(repo, "commit", "-q", "-m", "re-record duplicate-export after rename");
    const headText = git(repo, "show", `HEAD:${DEAD_CODE_FILE}`);
    expect(headText).toContain(
      "duplicate-export:shared:src/middle.ts|src/zebra.ts",
    );

    expect(await runScriptDirect(repo, ["--base", baseSha])).toMatchObject({
      exit: 0,
      stderr: "",
    });
  },
  processWatchdog(10),
);

test(
  "repeated dead-code keys pass when count stays the same, shrinks, or moves with a renamed file",
  async () => {
    const { repo, recordedHits } = await createFixture();
    const oldPath = "src/commands.ts";
    const newPath = "src/sub/commands.ts";
    const oldKey = `boundary-call-violation:${oldPath}:Bun.spawnSync`;
    const newKey = `boundary-call-violation:${newPath}:Bun.spawnSync`;
    const baseDeadCode = withDeadCodeKey(
      withDeadCodeKey(recordedHits[DEAD_CODE_FILE] ?? "", oldKey),
      oldKey,
    );
    const { sha: baseSha } = commitIn(repo, "seed repeated dead-code key", {
      [DEAD_CODE_FILE]: baseDeadCode,
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });

    commitIn(repo, "same count stays 2", {
      "src/note.ts": "export const sameCount = 2;\n",
    });
    expect(await runScriptDirect(repo, ["--base", baseSha])).toMatchObject({
      exit: 0,
      stderr: "",
    });

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "count shrinks from 2 to 1", {
      [DEAD_CODE_FILE]: withDeadCodeKey(
        recordedHits[DEAD_CODE_FILE] ?? "",
        oldKey,
      ),
    });
    expect(await runScriptDirect(repo, ["--base", baseSha])).toMatchObject({
      exit: 0,
      stderr: "",
    });

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    mkdirSync(join(repo, "src/sub"), { recursive: true });
    git(repo, "mv", oldPath, newPath);
    commitIn(repo, "rename file keeping repeated key count at 2", {
      [HEALTH_FILE]: (recordedHits[HEALTH_FILE] ?? "").replaceAll(
        oldPath,
        newPath,
      ),
      [DEAD_CODE_FILE]: baseDeadCode.replaceAll(oldPath, newPath),
    });
    expect(await runScriptDirect(repo, ["--base", baseSha])).toMatchObject({
      exit: 0,
      stderr: "",
    });

    commitIn(repo, "grow renamed repeated key from 2 to 3", {
      [DEAD_CODE_FILE]: withDeadCodeKey(
        baseDeadCode.replaceAll(oldPath, newPath),
        newKey,
      ),
    });
    const grown = await runScriptDirect(repo, ["--base", baseSha]);
    expect(grown.exit).toBe(1);
    expect(grown.stderr).toContain(newKey);
    expect(grown.stderr).toContain("Repair:");
  },
  processWatchdog(10),
);
