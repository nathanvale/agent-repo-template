import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  compareRecordedHitKeys,
  type CommittedText,
  type RecordedHitTexts,
} from "../../../generated-repository/scripts/recorded-hit-keys.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  createFixture,
  runScriptDirect,
} from "../../support/recorded-health-sizes-fixture.ts";

const DEAD_CODE_FILE = "recorded-hits/fallow-dead-code.json";
const DUPES_FILE = "recorded-hits/fallow-duplicates.json";
const HEALTH_FILE = "recorded-hits/fallow-health.json";
const APPROVALS_FILE = "recorded-hits/fallow-approvals.json";

function present(value: unknown): CommittedText {
  return { kind: "present", text: JSON.stringify(value) };
}

function emptyTexts(): RecordedHitTexts {
  return {
    deadCode: present({ kind: "dead-code", boundary_call_violations: [] }),
    dupes: present({
      kind: "dupes",
      clone_groups: [],
      clone_fingerprints: [],
      normalized_clone_fingerprints: [],
    }),
    approvals: present({ "dead-code": {}, dupes: {} }),
  };
}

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

function withHealthKey(
  baseText: string,
  identity: string,
  approved?: string,
): string {
  const parsed = JSON.parse(baseText) as {
    identity_finding_counts: Record<
      string,
      Record<string, { count: number; approved?: string }>
    >;
  };
  parsed.identity_finding_counts[identity] = {
    complexity_moderate:
      approved === undefined ? { count: 1 } : { count: 1, approved },
  };
  return jsonText(parsed);
}

test(
  "R7: new dead-code key and duplicates group pass with exact approval and are refused without it",
  async () => {
    const { repo, recordedHits } = await createFixture();
    const { sha: baseSha } = commitIn(repo, "seed approvals file", {
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });
    const key = "boundary-call-violation:src/commands.ts:Bun.spawn";
    const otherKey = "boundary-call-violation:src/long.ts:Bun.spawn";

    commitIn(repo, "approve new dead-code key", {
      [DEAD_CODE_FILE]: withDeadCodeKey(
        recordedHits[DEAD_CODE_FILE] ?? "",
        key,
      ),
      [APPROVALS_FILE]: jsonText({
        "dead-code": {
          [key]: { ticket: 364, reason: "day-one G4 hit", owner: "nathan" },
        },
        dupes: {},
      }),
    });
    expect(await runScriptDirect(repo, ["--base", baseSha])).toMatchObject({
      exit: 0,
      stderr: "",
    });

    commitIn(repo, "add unapproved second key", {
      [DEAD_CODE_FILE]: withDeadCodeKey(
        withDeadCodeKey(recordedHits[DEAD_CODE_FILE] ?? "", key),
        otherKey,
      ),
    });
    const unapproved = await runScriptDirect(repo, ["--base", baseSha]);
    expect(unapproved.exit).toBe(1);
    expect(unapproved.stderr).toContain(otherKey);
    expect(unapproved.stderr).not.toContain(key);

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "approve new dupes group", {
      [DUPES_FILE]: jsonText({
        kind: "dupes",
        clone_groups: ["src/commands.ts:1-8|src/long.ts:1-8"],
        clone_fingerprints: [],
        normalized_clone_fingerprints: [],
      }),
      [APPROVALS_FILE]: jsonText({
        "dead-code": {},
        dupes: {
          "src/commands.ts|src/long.ts": {
            ticket: 364,
            reason: "recorded duplicate",
            owner: "nathan",
          },
        },
      }),
    });
    expect(await runScriptDirect(repo, ["--base", baseSha])).toMatchObject({
      exit: 0,
      stderr: "",
    });
  },
  processWatchdog(10),
);

test(
  "R8: malformed approvals are refused naming file, key, and field",
  async () => {
    const { repo, recordedHits } = await createFixture();
    const { sha: baseSha } = commitIn(repo, "seed approvals file", {
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });
    const key = "boundary-call-violation:src/commands.ts:Bun.spawn";
    const badCases: readonly {
      readonly name: string;
      readonly entry: Record<string, unknown>;
      readonly expectedField: string;
    }[] = [
      {
        name: "missing ticket",
        entry: { reason: "why", owner: "nathan" },
        expectedField: "ticket",
      },
      {
        name: "non-integer ticket",
        entry: { ticket: 3.5, reason: "why", owner: "nathan" },
        expectedField: "ticket",
      },
      {
        name: "zero ticket",
        entry: { ticket: 0, reason: "why", owner: "nathan" },
        expectedField: "ticket",
      },
      {
        name: "empty reason",
        entry: { ticket: 364, reason: "   ", owner: "nathan" },
        expectedField: "reason",
      },
      {
        name: "missing owner",
        entry: { ticket: 364, reason: "why" },
        expectedField: "owner",
      },
      {
        name: "extra field",
        entry: { ticket: 364, reason: "why", owner: "nathan", extra: true },
        expectedField: "extra",
      },
    ];

    for (const bad of badCases) {
      git(repo, "checkout", "--quiet", "--detach", baseSha);
      commitIn(repo, `R8: ${bad.name}`, {
        [DEAD_CODE_FILE]: withDeadCodeKey(
          recordedHits[DEAD_CODE_FILE] ?? "",
          key,
        ),
        [APPROVALS_FILE]: jsonText({
          "dead-code": { [key]: bad.entry },
          dupes: {},
        }),
      });
      const res = await runScriptDirect(repo, ["--base", baseSha]);
      expect(res.exit).toBe(2);
      expect(res.stderr).toContain(APPROVALS_FILE);
      expect(res.stderr).toContain(key);
      expect(res.stderr).toContain(bad.expectedField);
    }
  },
  processWatchdog(10),
);

test(
  "R9: re-keyed approval passes on rename; approval left on old path is refused as an orphan",
  async () => {
    const { repo, recordedHits } = await createFixture();
    const oldPath = "src/commands.ts";
    const newPath = "src/sub/commands.ts";
    const oldKey = `boundary-call-violation:${oldPath}:Bun.spawnSync`;
    const newKey = `boundary-call-violation:${newPath}:Bun.spawnSync`;
    const approval = {
      ticket: 364,
      reason: "day-one G4 hit",
      owner: "nathan",
    };
    const baseDeadCode = withDeadCodeKey(
      recordedHits[DEAD_CODE_FILE] ?? "",
      oldKey,
    );
    const { sha: baseSha } = commitIn(repo, "seed hit with approval", {
      [DEAD_CODE_FILE]: baseDeadCode,
      [APPROVALS_FILE]: jsonText({
        "dead-code": { [oldKey]: approval },
        dupes: {},
      }),
    });

    mkdirSync(join(repo, "src/sub"), { recursive: true });
    git(repo, "mv", oldPath, newPath);
    commitIn(repo, "move file and re-key approval", {
      [HEALTH_FILE]: (recordedHits[HEALTH_FILE] ?? "").replaceAll(
        oldPath,
        newPath,
      ),
      [DEAD_CODE_FILE]: baseDeadCode.replaceAll(oldPath, newPath),
      [APPROVALS_FILE]: jsonText({
        "dead-code": { [newKey]: approval },
        dupes: {},
      }),
    });
    expect(await runScriptDirect(repo, ["--base", baseSha])).toMatchObject({
      exit: 0,
      stderr: "",
    });

    commitIn(repo, "leave approval on old path", {
      [APPROVALS_FILE]: jsonText({
        "dead-code": { [oldKey]: approval },
        dupes: {},
      }),
    });
    const orphan = await runScriptDirect(repo, ["--base", baseSha]);
    expect(orphan.exit).toBe(1);
    expect(orphan.stderr).toContain(oldKey);
    expect(orphan.stderr).toContain("orphan");
    expect(orphan.stderr).toContain("Repair:");

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "delete approval without rename while keeping hit", {
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });
    const removedSamePath = await runScriptDirect(repo, ["--base", baseSha]);
    expect(removedSamePath.exit).toBe(1);
    expect(removedSamePath.stderr).toContain(oldKey);
    expect(removedSamePath.stderr).toContain("removed");
    expect(removedSamePath.stderr).toContain("Repair:");

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    mkdirSync(join(repo, "src/sub"), { recursive: true });
    git(repo, "mv", oldPath, newPath);
    commitIn(repo, "move file, re-key hit, and drop approval", {
      [HEALTH_FILE]: (recordedHits[HEALTH_FILE] ?? "").replaceAll(
        oldPath,
        newPath,
      ),
      [DEAD_CODE_FILE]: baseDeadCode.replaceAll(oldPath, newPath),
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });
    const removedAfterRename = await runScriptDirect(repo, ["--base", baseSha]);
    expect(removedAfterRename.exit).toBe(1);
    expect(removedAfterRename.stderr).toContain(newKey);
    expect(removedAfterRename.stderr).toContain("removed");
    expect(removedAfterRename.stderr).toContain("Repair:");

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "remove hit and its approval together", {
      [DEAD_CODE_FILE]: recordedHits[DEAD_CODE_FILE] ?? "",
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });
    expect(await runScriptDirect(repo, ["--base", baseSha])).toMatchObject({
      exit: 0,
      stderr: "",
    });
  },
  processWatchdog(10),
);

test(
  "R10: new health key passes with approved text and is refused without it",
  async () => {
    const { repo, baseSha, recordedHits } = await createFixture();
    commitIn(repo, "R10: new unapproved health key", {
      [HEALTH_FILE]: withHealthKey(
        recordedHits[HEALTH_FILE] ?? "",
        "src/commands.ts\u0000addedFn",
      ),
    });
    const refused = await runScriptDirect(repo, ["--base", baseSha]);
    expect(refused.exit).toBe(1);
    expect(refused.stderr).toContain("addedFn");
    expect(refused.stderr).toContain("Repair:");

    git(repo, "checkout", "--quiet", "--detach", baseSha);
    commitIn(repo, "R10: new approved health key", {
      [HEALTH_FILE]: withHealthKey(
        recordedHits[HEALTH_FILE] ?? "",
        "src/commands.ts\u0000addedFn",
        "Ticket #374: approved new health hit",
      ),
    });
    const admitted = await runScriptDirect(repo, ["--base", baseSha]);
    expect(admitted).toMatchObject({ exit: 0, stderr: "" });
  },
  processWatchdog(10),
);

describe("compareRecordedHitKeys property-style class tests", () => {
  test("whole-path substitution respects start, end, colon, and pipe boundaries and never double-substitutes", () => {
    const renames = new Map([
      ["src/a.ts", "src/b.ts"],
      ["src/b.ts", "src/a.ts"],
      ["src/foo.ts", "src/sub/foo.ts"],
    ]);
    const patterns: readonly {
      readonly baseKey: string;
      readonly expectedHeadKey: string;
    }[] = [
      { baseKey: "src/foo.ts", expectedHeadKey: "src/sub/foo.ts" },
      {
        baseKey: "boundary-call-violation:src/foo.ts:Bun.spawnSync",
        expectedHeadKey: "boundary-call-violation:src/sub/foo.ts:Bun.spawnSync",
      },
      {
        baseKey: "duplicate-export:x:src/foo.ts|src/other.ts",
        expectedHeadKey: "duplicate-export:x:src/other.ts|src/sub/foo.ts",
      },
      {
        baseKey: "duplicate-export:swap:src/a.ts|src/b.ts",
        expectedHeadKey: "duplicate-export:swap:src/a.ts|src/b.ts",
      },
      {
        baseKey: "unused-file:other/src/foo.ts",
        expectedHeadKey: "unused-file:other/src/foo.ts",
      },
      {
        baseKey: "unused-file:src/foo.ts.bak",
        expectedHeadKey: "unused-file:src/foo.ts.bak",
      },
    ];

    const base = {
      ...emptyTexts(),
      deadCode: present({
        kind: "dead-code",
        entries: patterns.map((p) => p.baseKey),
      }),
    };
    const head = {
      ...emptyTexts(),
      deadCode: present({
        kind: "dead-code",
        entries: patterns.map((p) => p.expectedHeadKey),
      }),
    };

    expect(compareRecordedHitKeys({ renames, base, head })).toEqual({
      kind: "admitted",
    });

    const badHead = {
      ...emptyTexts(),
      deadCode: present({
        kind: "dead-code",
        entries: ["unused-file:other/src/sub/foo.ts"],
      }),
    };
    expect(compareRecordedHitKeys({ renames, base, head: badHead })).toEqual({
      kind: "refused",
      refusals: [
        {
          kind: "new-key",
          file: "dead-code",
          key: "unused-file:other/src/sub/foo.ts",
        },
      ],
    });
  });

  test("absent head approvals file refuses needed key with missing-approvals-file, and malformed wins over refusals", () => {
    const base = emptyTexts();
    const headMissingApprovals: RecordedHitTexts = {
      deadCode: present({
        kind: "dead-code",
        boundary_call_violations: [
          "boundary-call-violation:src/x.ts:Bun.spawn",
        ],
      }),
      dupes: base.dupes,
      approvals: { kind: "absent" },
    };
    expect(
      compareRecordedHitKeys({
        renames: new Map(),
        base,
        head: headMissingApprovals,
      }),
    ).toEqual({
      kind: "refused",
      refusals: [
        {
          kind: "missing-approvals-file",
          file: "dead-code",
          key: "boundary-call-violation:src/x.ts:Bun.spawn",
        },
      ],
    });

    const headMalformedApprovals: RecordedHitTexts = {
      deadCode: headMissingApprovals.deadCode,
      dupes: base.dupes,
      approvals: { kind: "present", text: "{ not json" },
    };
    const malformedResult = compareRecordedHitKeys({
      renames: new Map(),
      base,
      head: headMalformedApprovals,
    });
    expect(malformedResult.kind).toBe("malformed");
  });
});
