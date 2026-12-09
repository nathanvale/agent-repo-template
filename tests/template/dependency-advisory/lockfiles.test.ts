import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRoutesBlock } from "../../../src/bootstrap/agents-routes.ts";

const repository = join(import.meta.dir, "../../..");
const recordedAudit: unknown = JSON.parse(
  readFileSync(
    join(repository, "tests/fixtures/dependency-advisory/advisory-report.json"),
    "utf8",
  ),
);
const recordedEntries: unknown = Reflect.get(
  Object(recordedAudit),
  "cross-spawn",
);
const advisedRange = Array.isArray(recordedEntries)
  ? String(Reflect.get(Object(recordedEntries[0]), "vulnerable_versions"))
  : "";

function lockedVersion(lockfile: string, name: string): string {
  const parsed: unknown = Bun.JSONC.parse(
    readFileSync(join(repository, lockfile), "utf8"),
  );
  const packages: unknown = Reflect.get(Object(parsed), "packages");
  const entry: unknown = Reflect.get(Object(packages), name);
  const resolved = Array.isArray(entry) ? String(entry[0]) : "";
  return resolved.slice(name.length + 1);
}

test.each([
  ["the template", "bun.lock"],
  ["a generated repository", "generated-repository/bun.lock"],
])(
  "%s locks cross-spawn outside the critical advisory's range",
  (_home, lockfile) => {
    const version = lockedVersion(lockfile, "cross-spawn");
    expect(version).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(advisedRange).toBe(">=7.0.0 <7.1.0");
    expect(Bun.semver.satisfies(version, advisedRange)).toBe(false);
  },
);

test.each([
  ["the template", "bunfig.toml"],
  ["a generated repository", "generated-repository/settings/bunfig.toml"],
])("%s holds new package versions back three days", (_home, bunfig) => {
  const parsed: unknown = Bun.TOML.parse(
    readFileSync(join(repository, bunfig), "utf8"),
  );
  const install: unknown = Reflect.get(Object(parsed), "install");
  expect(Reflect.get(Object(install), "minimumReleaseAge")).toBe("3d");
});

test.each([
  ["the template", ".github/workflows/ci.yml"],
  ["a generated repository", "generated-repository/hosted-check/ci.yml"],
])(
  "%s's Hosted check fails on a high or critical advisory, right after install",
  (_home, workflow) => {
    const parsed: unknown = Bun.YAML.parse(
      readFileSync(join(repository, workflow), "utf8"),
    );
    const jobs: unknown = Reflect.get(Object(parsed), "jobs");
    const steps: unknown = Reflect.get(
      Object(Reflect.get(Object(jobs), "check")),
      "steps",
    );
    const runs = Array.isArray(steps)
      ? steps.map((step) => String(Reflect.get(Object(step), "run")))
      : [];
    const install = runs.indexOf("bun install --frozen-lockfile");
    expect(install).toBeGreaterThanOrEqual(0);
    expect(runs[install + 1]).toBe("bun audit --audit-level=high");
  },
);

test("the check routes name why a package is installed, without --top, and the urgent patch", () => {
  const block = checkRoutesBlock();
  expect(block).toContain("- Why a package is installed: `bun why <package>`.");
  expect(block).not.toContain("--top");
  expect(block).toContain(
    "- Urgent patch inside the 3-day wait: `bun update <package> --minimum-release-age-excludes=<package>` (a plain `bun install` keeps the version `bun.lock` already records).",
  );
});
