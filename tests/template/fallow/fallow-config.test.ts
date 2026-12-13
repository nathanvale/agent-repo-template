import { describe, expect, test } from "bun:test";
import { cpSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();
const variants = [
  { name: "template", config: ".fallowrc.json", manifest: "package.json" },
  {
    name: "generated repository",
    config: "generated-repository/settings/.fallowrc.json",
    manifest: "generated-repository/settings/package.json",
  },
] as const;

function jsonAt(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(
    readFileSync(join(repository, path), "utf8"),
  );
  if (typeof parsed !== "object" || parsed === null)
    throw new Error(`${path} is not an object`);
  return Object.fromEntries(Object.entries(parsed));
}

function section(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null)
    throw new Error("a section is not an object");
  return Object.fromEntries(Object.entries(value));
}

function hookOf(manifest: string): string {
  return manifest.startsWith("generated-repository/")
    ? "generated-repository/settings/.githooks/pre-commit"
    : ".githooks/pre-commit";
}

const errorRules = [
  "weakened-tests",
  "added-suppression",
  "complexity-cyclomatic",
  "complexity-cognitive",
  "complexity-file-lines",
  "require-suppression-reason",
  "stale-suppressions",
  "unlisted-dependencies",
  "unresolved-imports",
];

describe.each(variants)(
  "Fallow settings in the $name",
  ({ config, manifest }) => {
    const settings = jsonAt(config);
    const scripts = section(jsonAt(manifest).scripts);

    test("the diff rules and the pinned rules are errors", () => {
      const rules = section(settings.rules);
      for (const rule of errorRules) expect(rules[rule]).toBe("error");
      expect(rules).not.toHaveProperty("package-cycle");
      expect(section(settings.health).maxFileLines).toBe(500);
    });

    test("every baseline lives in recorded-hits and audit entries expire after 7 days", () => {
      expect(section(settings.audit)).toMatchObject({
        deadCodeBaseline: "recorded-hits/fallow-dead-code.json",
        dupesBaseline: "recorded-hits/fallow-duplicates.json",
        healthBaseline: "recorded-hits/fallow-health.json",
        cacheMaxAgeDays: 7,
      });
    });

    test("Fallow and its type-aware backend are at 3.52.0", () => {
      const dev = section(jsonAt(manifest).devDependencies);
      expect(dev.fallow).toBe("3.52.0");
      expect(dev["fallow-type-aware"]).toBe("3.52.0");
    });

    test("the static check runs the full run, the stale entry check, and the gate against the merge base", () => {
      const steps = String(scripts["check:static"]);
      const gateScript = manifest.startsWith("generated-repository/")
        ? "scripts/check-fallow-gate.ts"
        : "generated-repository/scripts/check-fallow-gate.ts";
      expect(steps).toContain(
        manifest.startsWith("generated-repository/")
          ? "quality:fallow:check &&"
          : "quality:fallow &&",
      );
      if (manifest.startsWith("generated-repository/")) {
        expect(scripts["quality:fallow:check"]).toBe(
          "bun --no-install scripts/check-fallow.ts",
        );
      }
      expect(steps).toContain("quality:fallow:prune-check");
      expect(steps).toContain("quality:fallow:gate");
      expect(scripts["quality:fallow:gate"]).toBe(
        `bun --no-install ${gateScript}`,
      );
      expect(scripts["quality:fallow:prune-check"]).toContain(
        "fallow baselines prune --check",
      );
    });

    test("the commit hook audits the staged tree through the gate against the merge base", () => {
      const hook = readFileSync(join(repository, hookOf(manifest)), "utf8");
      const gateScript = manifest.startsWith("generated-repository/")
        ? "scripts/check-fallow-gate.ts"
        : "generated-repository/scripts/check-fallow-gate.ts";
      expect(hook).toContain(`${gateScript} --staged`);
    });

    test("recording a baseline reads only complexity, so no refactoring target needs an approval", () => {
      expect(scripts["quality:fallow:record-hits"]).toContain(
        "fallow health --report-only --complexity",
      );
    });
  },
);

function project(config: string, files: Record<string, string>): string {
  const root = folder("fallow-guard-");
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  cpSync(join(repository, config), join(root, ".fallowrc.json"));
  writeFileSync(
    join(root, "package.json"),
    '{"name":"guard","private":true,"type":"module"}\n',
  );
  for (const [path, text] of Object.entries(files)) write(root, path, text);
  return root;
}

describe("fallow guard", () => {
  function zoneOf(root: string, path: string): string {
    const result = Bun.spawnSync(
      [
        join(root, "node_modules/.bin/fallow"),
        "guard",
        "--format",
        "json",
        "--quiet",
        path,
      ],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const report = section(JSON.parse(result.stdout.toString()));
    const files: unknown[] = Array.isArray(report.files) ? report.files : [];
    return String(section(section(files[0]).zone).name);
  }

  test("names the template's front-door zone for src/cli.ts", () => {
    const root = project(".fallowrc.json", {
      "src/cli.ts": "export const x = 1;\n",
    });
    expect(zoneOf(root, "src/cli.ts")).toBe("front-door");
  });

  test("names the template's Subject folder zone for a file inside a Subject folder", () => {
    const root = project(".fallowrc.json", {
      "src/toolchain/toolchain.ts": "export const x = 1;\n",
    });
    expect(zoneOf(root, "src/toolchain/toolchain.ts")).toBe("toolchain");
  });

  test("names the template's process-runner zone for scripts/process-runner.ts", () => {
    const root = project(".fallowrc.json", {
      "scripts/process-runner.ts": 'Bun.spawn(["true"]);\n',
    });
    expect(zoneOf(root, "scripts/process-runner.ts")).toBe("process-runner");
  });

  test("names a generated repository's subject zone for a subject folder", () => {
    const root = project("generated-repository/settings/.fallowrc.json", {
      "src/widgets/thing.ts": "export const x = 1;\n",
    });
    expect(zoneOf(root, "src/widgets/thing.ts")).toStartWith("subject");
  });
});

describe("fallow architecture boundaries", () => {
  function runBoundaries(root: string) {
    const result = Bun.spawnSync(
      [
        join(root, "node_modules/.bin/fallow"),
        "architecture",
        "--boundaries",
        "--format",
        "json",
        "--quiet",
        "--fail-on-issues",
        "--no-cache",
        "--root",
        root,
      ],
      { cwd: root, stdout: "pipe", stderr: "pipe" },
    );
    const report = section(JSON.parse(result.stdout.toString()));
    return {
      exitCode: result.exitCode,
      stderr: result.stderr.toString(),
      coverageViolations: Array.isArray(report.boundary_coverage_violations)
        ? report.boundary_coverage_violations.map((entry) => section(entry))
        : [],
      boundaryViolations: Array.isArray(report.boundary_violations)
        ? report.boundary_violations.map((entry) => section(entry))
        : [],
      callViolations: Array.isArray(report.boundary_call_violations)
        ? report.boundary_call_violations.map((entry) => {
            const item = section(entry);
            return {
              path: item.path,
              zone: item.zone,
              callee: item.callee,
              pattern: item.pattern,
            };
          })
        : [],
    };
  }

  test("refuses an unzoned folder src/stray/x.ts under requireAllFiles while allowing a zoned Subject folder", () => {
    const stray = project(".fallowrc.json", {
      "src/stray/x.ts": "export const x = 1;\n",
    });
    const strayOutcome = runBoundaries(stray);
    expect(strayOutcome.exitCode, strayOutcome.stderr).toBe(1);
    expect(strayOutcome.coverageViolations.map((item) => item.path)).toEqual([
      "src/stray/x.ts",
    ]);

    const zoned = project(".fallowrc.json", {
      "src/toolchain/x.ts": "export const x = 1;\n",
    });
    const zonedOutcome = runBoundaries(zoned);
    expect(zonedOutcome.exitCode, zonedOutcome.stderr).toBe(0);
    expect(zonedOutcome.coverageViolations).toEqual([]);
  });

  test("refuses src/pending/command.ts importing from src/commits/ while allowing an import from src/shared/", () => {
    const forbidden = project(".fallowrc.json", {
      "src/commits/labels.ts": "export const label = 'fix';\n",
      "src/pending/command.ts":
        'import { label } from "../commits/labels.ts";\nexport const pending = label;\n',
    });
    const forbiddenOutcome = runBoundaries(forbidden);
    expect(forbiddenOutcome.exitCode, forbiddenOutcome.stderr).toBe(1);
    expect(forbiddenOutcome.boundaryViolations).toMatchObject([
      {
        from_path: "src/pending/command.ts",
        to_path: "src/commits/labels.ts",
        from_zone: "pending",
        to_zone: "commits",
      },
    ]);

    const allowed = project(".fallowrc.json", {
      "src/shared/helper.ts": "export const helper = 1;\n",
      "src/pending/command.ts":
        'import { helper } from "../shared/helper.ts";\nexport const pending = helper;\n',
    });
    const allowedOutcome = runBoundaries(allowed);
    expect(allowedOutcome.exitCode, allowedOutcome.stderr).toBe(0);
    expect(allowedOutcome.boundaryViolations).toEqual([]);
  });

  const expectedForbiddenCallees = [
    "Bun.spawnSync",
    "Bun.spawn",
    "bun.spawn",
    "bun.spawnSync",
    "child_process.*",
    "process.exit",
  ];
  const callExemptZones = new Set(["process-runner", "tests", "lint-config"]);

  test("allows scripts/process-runner.ts to call Bun.spawn without a call violation", () => {
    const runner = project(".fallowrc.json", {
      "scripts/process-runner.ts":
        'export const run = () => Bun.spawn(["true"]);\n',
    });
    const outcome = runBoundaries(runner);
    expect(outcome.exitCode, outcome.stderr).toBe(0);
    expect(outcome.boundaryViolations).toEqual([]);
    expect(outcome.callViolations).toEqual([]);
  });

  test("forbids the full G4 callee list in every zone except process-runner, tests and lint-config", () => {
    const boundaries = section(jsonAt(".fallowrc.json").boundaries);
    const zones = Array.isArray(boundaries.zones)
      ? boundaries.zones.map((entry) => String(section(entry).name))
      : [];
    const expectedFrom = zones
      .filter((name) => !callExemptZones.has(name))
      .sort();
    const calls = section(boundaries.calls);
    const forbidden = Array.isArray(calls.forbidden)
      ? calls.forbidden.map((entry) => section(entry))
      : [];
    const actualFrom = forbidden.map((entry) => String(entry.from)).sort();
    expect(actualFrom).toEqual(expectedFrom);
    for (const entry of forbidden) {
      const callees = Array.isArray(entry.callee)
        ? entry.callee.map((item) => String(item))
        : [String(entry.callee)];
      expect([...callees].sort()).toEqual([...expectedForbiddenCallees].sort());
    }
  });

  const forbiddenCallCases = [
    {
      form: "Bun.spawnSync",
      code: 'Bun.spawnSync(["true"]);\n',
      callee: "Bun.spawnSync",
      pattern: "Bun.spawnSync",
    },
    {
      form: "Bun.spawn",
      code: 'Bun.spawn(["true"]);\n',
      callee: "Bun.spawn",
      pattern: "Bun.spawn",
    },
    {
      form: 'import { spawnSync } from "node:child_process"',
      code: 'import { spawnSync } from "node:child_process";\nspawnSync("true");\n',
      callee: "spawnSync",
      pattern: "child_process.*",
    },
    {
      form: 'import { spawn } from "bun"',
      code: 'import { spawn } from "bun";\nspawn(["true"]);\n',
      callee: "spawn",
      pattern: "bun.spawn",
    },
    {
      form: 'import { spawn as go } from "bun"',
      code: 'import { spawn as go } from "bun";\ngo(["true"]);\n',
      callee: "go",
      pattern: "bun.spawn",
    },
    {
      form: "process.exit",
      code: "process.exit(1);\n",
      callee: "process.exit",
      pattern: "process.exit",
    },
  ] as const;

  for (const { form, code, callee, pattern } of forbiddenCallCases)
    test(`refuses ${form} in a zoned file with a call violation`, () => {
      const fixture = project(".fallowrc.json", {
        "src/pending/command.ts": code,
      });
      const outcome = runBoundaries(fixture);
      expect(outcome.exitCode, outcome.stderr).toBe(1);
      expect(outcome.boundaryViolations).toEqual([]);
      expect(outcome.callViolations).toEqual([
        {
          path: "src/pending/command.ts",
          zone: "pending",
          callee,
          pattern,
        },
      ]);
    });

  test("pins const { spawnSync } = Bun as unproved for Fallow so repository/process-runner-only holds it", () => {
    const fixture = project(".fallowrc.json", {
      "src/pending/command.ts":
        'const { spawnSync } = Bun;\nspawnSync(["true"]);\n',
    });
    const outcome = runBoundaries(fixture);
    expect(outcome.exitCode, outcome.stderr).toBe(0);
    expect(outcome.boundaryViolations).toEqual([]);
    expect(outcome.callViolations).toEqual([]);
  });
});

test("every Fallow skill stub carries the version pinned in package.json", () => {
  const pin = String(section(jsonAt("package.json").devDependencies).fallow);
  const stubs = [
    ".agents/skills/fallow/SKILL.md",
    ".agents/skills/fallow-setup/SKILL.md",
    ".claude/skills/fallow/SKILL.md",
    ".claude/skills/fallow-setup/SKILL.md",
  ];
  const mismatches = stubs.flatMap((stub) => {
    const version = /<!-- fallow:agent-install [^\n]*version=([^\s>]+)/.exec(
      readFileSync(join(repository, stub), "utf8"),
    )?.[1];
    return version === pin
      ? []
      : [
          `${stub} carries version=${version ?? "none"}, expected ${pin}. Repair: bunx fallow agent install`,
        ];
  });
  expect(mismatches).toEqual([]);
});

test("every recorded finding in fallow-health.json carries an approved note", () => {
  const health = jsonAt("recorded-hits/fallow-health.json");
  const missing: string[] = [];
  for (const bucket of ["finding_counts", "identity_finding_counts"] as const) {
    const entries = section(health[bucket]);
    for (const [target, metrics] of Object.entries(entries)) {
      for (const [metric, entry] of Object.entries(section(metrics))) {
        const approved = section(entry).approved;
        if (typeof approved !== "string" || approved.trim().length === 0)
          missing.push(`${bucket}.${target}.${metric}`);
      }
    }
  }
  expect(missing).toEqual([]);
});
