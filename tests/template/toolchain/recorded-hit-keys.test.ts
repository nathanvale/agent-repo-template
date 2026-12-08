import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { commitIn, git, gitEnv, inherited } from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import {
  createFixture,
  runScriptDirect,
} from "../../support/recorded-health-sizes-fixture.ts";

const DEAD_CODE_FILE = "recorded-hits/fallow-dead-code.json";
const DUPES_FILE = "recorded-hits/fallow-duplicates.json";
const HEALTH_FILE = "recorded-hits/fallow-health.json";
const APPROVALS_FILE = "recorded-hits/fallow-approvals.json";
const ESLINT_FILE = "recorded-hits/eslint-suppressions.json";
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

function withDupes(
  groups: readonly string[],
  fingerprints: readonly string[] = [],
  normalized: readonly string[] = [],
): string {
  return jsonText({
    kind: "dupes",
    clone_groups: groups,
    clone_fingerprints: fingerprints,
    normalized_clone_fingerprints: normalized,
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

function substitutePath(
  text: string,
  oldPath: string,
  newPath: string,
): string {
  return text.replaceAll(oldPath, newPath);
}

test(
  "R1 and R2: renamed file re-keyed by path substitution passes, and an extra key on the renamed path is refused naming only that key",
  async () => {
    const { repo, recordedHits } = await createFixture();
    const oldPath = "src/commands.ts";
    const newPath = "src/sub/commands.ts";
    const baseDeadKey = `boundary-call-violation:${oldPath}:Bun.spawnSync`;
    const baseDeadCode = withDeadCodeKey(
      recordedHits[DEAD_CODE_FILE] ?? "",
      baseDeadKey,
    );
    const baseDupes = withDupes(
      [`${oldPath}:1-8|src/long.ts:1-8`],
      ["dup:11111111:2"],
      ["dup:22222222:2"],
    );
    const baseEslint = jsonText({
      [oldPath]: {
        "repository/no-foo": { count: 2, approved: "Ticket #1: base" },
      },
    });
    const baseHealth = recordedHits[HEALTH_FILE] ?? "";

    const { sha: baseSha } = commitIn(repo, "seed base hits", {
      [DEAD_CODE_FILE]: baseDeadCode,
      [DUPES_FILE]: baseDupes,
      [ESLINT_FILE]: baseEslint,
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });

    mkdirSync(join(repo, "src/sub"), { recursive: true });
    git(repo, "mv", oldPath, newPath);
    commitIn(repo, "R1: move file and re-key hits", {
      "src/cli.ts":
        'import { nest, route } from "./sub/commands.ts";\nimport { total } from "./long.ts";\nexport function main(): number {\n  return route(1) + nest(1) + total;\n}\nmain();\n',
      "tests/cli.test.ts":
        'import { expect, test } from "bun:test";\nimport { nest, route } from "../src/sub/commands.ts";\nimport { total } from "../src/long.ts";\ntest("uses modules", () => {\n  expect(route(1) + nest(1) + total).toBeGreaterThanOrEqual(0);\n});\n',
      [DEAD_CODE_FILE]: substitutePath(baseDeadCode, oldPath, newPath),
      [DUPES_FILE]: substitutePath(baseDupes, oldPath, newPath),
      [HEALTH_FILE]: substitutePath(baseHealth, oldPath, newPath),
      [ESLINT_FILE]: substitutePath(baseEslint, oldPath, newPath),
    });

    const r1 = await runScriptDirect(repo, ["--base", "HEAD~1"]);
    expect(r1).toMatchObject({ exit: 0, stderr: "" });

    const extraKey = `boundary-call-violation:${newPath}:Bun.spawn`;
    commitIn(repo, "R2: add extra dead-code key on renamed path", {
      [DEAD_CODE_FILE]: withDeadCodeKey(
        substitutePath(baseDeadCode, oldPath, newPath),
        extraKey,
      ),
    });

    const r2 = await runScriptDirect(repo, ["--base", baseSha]);
    expect(r2.exit).toBe(1);
    expect(r2.stderr).toContain(extraKey);
    expect(r2.stderr).not.toContain("Bun.spawnSync");
    expect(r2.stderr).toContain("Repair:");
  },
  processWatchdog(10),
);

function normalizeFallowRefusedLine(line: string): string | undefined {
  const match = /^ {2}([a-z0-9_]+): (.+)$/.exec(line);
  if (match === null) return undefined;
  const [, section, rawValue] = match;
  if (section === undefined || rawValue === undefined) return undefined;
  if (section === "identity_finding_counts") {
    const withoutCount = rawValue.replace(/ \(count \d+\)$/, "");
    const [identity = "", ...rest] = withoutCount.split(" ");
    const colonIndex = identity.indexOf(":");
    const normalized =
      colonIndex === -1
        ? identity
        : `${identity.slice(0, colonIndex)} ${identity.slice(colonIndex + 1)}`;
    return `identity_finding_counts ${normalized} ${rest.join(" ")}`.trim();
  }
  if (section === "finding_counts") {
    return `finding_counts ${rawValue.replace(/ \(count \d+\)$/, "")}`;
  }
  return rawValue;
}

function parseFallowRefusedKeys(stderr: string): readonly string[] {
  const lines = stderr.split("\n");
  const startIndex = lines.findIndex((line) =>
    line.startsWith("Baseline growth gate failed:"),
  );
  if (startIndex === -1) return [];
  return lines
    .slice(startIndex + 1)
    .flatMap((line) => normalizeFallowRefusedLine(line) ?? [])
    .toSorted();
}

function parseScriptRefusedKeys(stderr: string): readonly string[] {
  const keys: string[] = [];
  for (const line of stderr.split("\n")) {
    if (line.trim() === "") continue;
    const match = /^recorded-hits\/[^:]+: (.+?) is new since /.exec(line);
    keys.push(match?.[1] ?? line);
  }
  return keys.toSorted();
}

test(
  "R3: parity with Fallow --fail-on-baseline-growth for dead-code, duplicates, and health with no rename",
  async () => {
    const { repo, recordedHits } = await createFixture();
    commitIn(repo, "add empty approvals", {
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });
    const cleanBase = git(repo, "rev-parse", "HEAD");

    const runOracle = (base: string) =>
      spawnBounded(
        [
          FALLOW_BIN,
          "--format",
          "json",
          "--quiet",
          "--baseline-mode",
          "identity",
          "--baseline",
          DEAD_CODE_FILE,
          "--dupes-baseline",
          DUPES_FILE,
          "--health-baseline",
          HEALTH_FILE,
          "--fail-on-baseline-growth",
          "--baseline-base",
          base,
        ],
        { cwd: repo, env: { ...inherited(), ...gitEnv }, processGroup: true },
      );

    const cases: readonly {
      readonly name: string;
      readonly changes: Record<string, string>;
      readonly expectedExtraKeys: readonly string[];
    }[] = [
      {
        name: "dead-code",
        changes: {
          [DEAD_CODE_FILE]: withDeadCodeKey(
            recordedHits[DEAD_CODE_FILE] ?? "",
            "boundary-call-violation:src/commands.ts:Bun.spawn",
          ),
        },
        expectedExtraKeys: [],
      },
      {
        name: "duplicates",
        changes: {
          [DUPES_FILE]: withDupes(
            ["src/commands.ts:1-8|src/long.ts:1-8"],
            ["dup:aaaa1111:2"],
            ["dup:bbbb2222:2"],
          ),
        },
        expectedExtraKeys: ["dup:aaaa1111:2", "src/commands.ts|src/long.ts"],
      },
      {
        name: "health",
        changes: {
          [HEALTH_FILE]: withHealthKey(
            recordedHits[HEALTH_FILE] ?? "",
            "src/commands.ts\u0000extraFn",
          ),
        },
        expectedExtraKeys: [],
      },
    ];

    for (const entry of cases) {
      git(repo, "checkout", "--quiet", "--detach", cleanBase);
      commitIn(repo, `R3: grow ${entry.name}`, entry.changes);
      const scriptResult = await runScriptDirect(repo, ["--base", cleanBase]);
      const oracleResult = await runOracle(cleanBase);
      expect(oracleResult.exit, entry.name).not.toBe(0);
      expect(scriptResult.exit, entry.name).toBe(1);
      const fallowKeys = parseFallowRefusedKeys(oracleResult.stderr);
      const scriptKeys = parseScriptRefusedKeys(scriptResult.stderr);
      expect(fallowKeys.length, entry.name).toBeGreaterThan(0);
      for (const key of fallowKeys) {
        expect(
          scriptKeys,
          `${entry.name}: missing Fallow key ${key}`,
        ).toContain(key);
      }
      const fallowKeySet = new Set(fallowKeys);
      const extraKeys = scriptKeys.filter((key) => !fallowKeySet.has(key));
      expect(extraKeys, `${entry.name}: unexpected extra refusals`).toEqual([
        ...entry.expectedExtraKeys,
      ]);
    }

    git(repo, "checkout", "--quiet", "--detach", cleanBase);
    commitIn(repo, "R3 repeated-key: seed one forbidden call", {
      ".fallowrc.json": jsonText({
        entry: ["src/cli.ts"],
        boundaries: {
          zones: [{ name: "app", patterns: ["src/**"] }],
          rules: [{ from: "app", allow: ["app"] }],
          calls: { forbidden: [{ from: "app", callee: "Bun.spawnSync" }] },
        },
      }),
      "src/cli.ts":
        'export function runOne() { return Bun.spawnSync(["echo", "1"]); }\nrunOne();\n',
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
    git(repo, "commit", "-q", "-m", "R3 repeated-key: record base key");
    const repeatedBase = git(repo, "rev-parse", "HEAD");

    commitIn(repo, "R3 repeated-key: add second identical call", {
      "src/cli.ts":
        'export function runOne() { return Bun.spawnSync(["echo", "1"]); }\nexport function runTwo() { return Bun.spawnSync(["echo", "2"]); }\nrunOne();\nrunTwo();\n',
    });
    await recordDeadCode();
    git(repo, "add", DEAD_CODE_FILE);
    git(
      repo,
      "commit",
      "-q",
      "-m",
      "R3 repeated-key: record two identical keys",
    );

    const repeatedScript = await runScriptDirect(repo, [
      "--base",
      repeatedBase,
    ]);
    const repeatedOracle = await runOracle(repeatedBase);
    expect(repeatedOracle.exit, "repeated-key oracle").not.toBe(0);
    expect(repeatedScript.exit, "repeated-key script").toBe(1);
    const repeatedFallowKeys = parseFallowRefusedKeys(repeatedOracle.stderr);
    const repeatedScriptKeys = parseScriptRefusedKeys(repeatedScript.stderr);
    expect(repeatedFallowKeys).toEqual([
      "boundary-call-violation:src/cli.ts:Bun.spawnSync",
    ]);
    expect(repeatedScriptKeys).toEqual(repeatedFallowKeys);

    commitIn(repo, "R3 repeated-key: approve repeated key", {
      [APPROVALS_FILE]: jsonText({
        "dead-code": {
          "boundary-call-violation:src/cli.ts:Bun.spawnSync": {
            ticket: 374,
            reason: "approved repeated call",
            owner: "nathan",
          },
        },
        dupes: {},
      }),
    });
    expect(await runScriptDirect(repo, ["--base", repeatedBase])).toMatchObject(
      {
        exit: 0,
        stderr: "",
      },
    );
  },
  processWatchdog(10),
);

test(
  "R4: renamed file ESLint suppression count growth with carried approved is refused; same count passes",
  async () => {
    const { repo, recordedHits } = await createFixture();
    const oldPath = "src/commands.ts";
    const newPath = "src/sub/commands.ts";
    const baseEslint = jsonText({
      [oldPath]: {
        "repository/no-foo": { count: 2, approved: "Ticket #1: base" },
      },
    });
    const { sha: baseSha } = commitIn(repo, "seed eslint suppression", {
      [ESLINT_FILE]: baseEslint,
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });

    const moveWithCount = (count: number) => {
      git(repo, "checkout", "--quiet", "--detach", baseSha);
      mkdirSync(join(repo, "src/sub"), { recursive: true });
      git(repo, "mv", oldPath, newPath);
      commitIn(repo, `move with count ${count}`, {
        [HEALTH_FILE]: substitutePath(
          recordedHits[HEALTH_FILE] ?? "",
          oldPath,
          newPath,
        ),
        [ESLINT_FILE]: jsonText({
          [newPath]: {
            "repository/no-foo": { count, approved: "Ticket #1: base" },
          },
        }),
      });
      return runScriptDirect(repo, ["--base", baseSha]);
    };

    expect(await moveWithCount(2)).toMatchObject({ exit: 0, stderr: "" });
    const grown = await moveWithCount(3);
    expect(grown.exit).toBe(1);
    expect(grown.stderr).toContain(newPath);
    expect(grown.stderr).toContain("grew from 2");
    expect(grown.stderr).toContain("to 3");
  },
  processWatchdog(10),
);

test(
  "R5: moved duplicates group with shifted line ranges passes; a second group for the same path pair is refused",
  async () => {
    const { repo, recordedHits } = await createFixture();
    const oldPath = "src/commands.ts";
    const newPath = "src/sub/commands.ts";
    const { sha: baseSha } = commitIn(repo, "seed dupes", {
      [DUPES_FILE]: withDupes(
        [`${oldPath}:1-8|src/long.ts:1-8`],
        ["dup:11111111:2"],
        ["dup:22222222:2"],
      ),
      [APPROVALS_FILE]: jsonText({ "dead-code": {}, dupes: {} }),
    });

    mkdirSync(join(repo, "src/sub"), { recursive: true });
    git(repo, "mv", oldPath, newPath);
    commitIn(repo, "move with shifted line ranges", {
      [HEALTH_FILE]: substitutePath(
        recordedHits[HEALTH_FILE] ?? "",
        oldPath,
        newPath,
      ),
      [DUPES_FILE]: withDupes(
        [`${newPath}:4-11|src/long.ts:1-8`],
        ["dup:11111111:2"],
        ["dup:22222222:2"],
      ),
    });

    expect(await runScriptDirect(repo, ["--base", baseSha])).toMatchObject({
      exit: 0,
      stderr: "",
    });

    commitIn(repo, "add second group for same path pair", {
      [DUPES_FILE]: withDupes(
        [
          `${newPath}:4-11|src/long.ts:1-8`,
          `${newPath}:20-28|src/long.ts:20-28`,
        ],
        ["dup:11111111:2"],
        ["dup:22222222:2"],
      ),
    });

    const secondGroup = await runScriptDirect(repo, ["--base", baseSha]);
    expect(secondGroup.exit).toBe(1);
    expect(secondGroup.stderr).toContain(`src/long.ts|${newPath}`);
    expect(secondGroup.stderr).toContain("Repair:");
  },
  processWatchdog(10),
);
