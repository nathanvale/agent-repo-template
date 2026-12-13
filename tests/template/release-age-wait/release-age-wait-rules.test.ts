import { afterAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  collectLockedVersions,
  collectPinnedVersions,
  diffNewVersions,
  judgeReleaseAgeWait,
  parseBunfigReleaseAgeWait,
} from "../../../src/release-age-wait/rules.ts";
import { lookupPackageTimes } from "../../../src/release-age-wait/seam.ts";
import { testFolder } from "../../support/test-folder.ts";

const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

function waitSetTo(tomlValue: string) {
  return parseBunfigReleaseAgeWait(
    `[install]\nminimumReleaseAge = ${tomlValue}\n`,
  );
}

describe("release-age-wait boundary property", () => {
  const durations: ReadonlyArray<{
    readonly raw: string;
    readonly seconds: number;
  }> = [
    { raw: '"1s"', seconds: 1 },
    { raw: '"30m"', seconds: 1_800 },
    { raw: '"1h"', seconds: 3_600 },
    { raw: '"72h"', seconds: 259_200 },
    { raw: '"3d"', seconds: 259_200 },
    { raw: '"1w"', seconds: 604_800 },
    { raw: "259200", seconds: 259_200 },
    { raw: '"259200"', seconds: 259_200 },
  ];

  const baseTimesMs = [
    Date.UTC(2026, 0, 1, 0, 0, 0),
    Date.UTC(2026, 5, 15, 12, 34, 56),
    Date.UTC(2026, 11, 1, 15, 9, 0),
    Date.UTC(2026, 11, 4, 23, 59, 59),
  ];

  test("judges exact release-age-wait boundary as allowed, one second under as refused, and one second over as allowed across generated durations and timestamps", () => {
    for (const { raw, seconds } of durations) {
      const parsed = waitSetTo(raw);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.wait.seconds).toBe(seconds);
      expect(parsed.wait.milliseconds).toBe(seconds * 1_000);

      for (const publishedAtMs of baseTimesMs) {
        const publishedAt = new Date(publishedAtMs).toISOString();
        const exactBoundaryMs = publishedAtMs + seconds * 1_000;
        const expectedAllowedAt = new Date(exactBoundaryMs).toISOString();

        const exact = judgeReleaseAgeWait(
          publishedAt,
          exactBoundaryMs,
          parsed.wait,
        );
        expect(exact).toEqual({
          ok: true,
          allowed: true,
          publishedAt,
          allowedAt: expectedAllowedAt,
        });

        const oneSecondUnder = judgeReleaseAgeWait(
          publishedAt,
          exactBoundaryMs - 1_000,
          parsed.wait,
        );
        expect(oneSecondUnder).toEqual({
          ok: true,
          allowed: false,
          publishedAt,
          allowedAt: expectedAllowedAt,
        });

        const oneSecondOver = judgeReleaseAgeWait(
          publishedAt,
          exactBoundaryMs + 1_000,
          parsed.wait,
        );
        expect(oneSecondOver).toEqual({
          ok: true,
          allowed: true,
          publishedAt,
          allowedAt: expectedAllowedAt,
        });
      }
    }
  });
});

describe("release-age-wait parser must-refuse inputs", () => {
  test("refuses malformed bunfig.toml and unreadable minimumReleaseAge values", () => {
    expect(parseBunfigReleaseAgeWait("[install\nminimumReleaseAge =").ok).toBe(
      false,
    );
    expect(parseBunfigReleaseAgeWait("[test]\nonlyFailures = true\n").ok).toBe(
      false,
    );
    for (const bad of [
      '""',
      '"   "',
      '"-3d"',
      '"3x"',
      '"3.5d"',
      '"3 days"',
      "true",
      "[]",
      "{}",
      "-1",
      "1.5",
      "nan",
      "inf",
    ]) {
      expect(waitSetTo(bad).ok, bad).toBe(false);
    }
  });

  test("refuses invalid JSON in package.json and invalid JSONC in bun.lock", () => {
    expect(collectPinnedVersions("{bad json", "package.json").ok).toBe(false);
    expect(collectLockedVersions("{bad jsonc", "bun.lock").ok).toBe(false);
  });

  test("collects npm alias pins and diffs only new versions against base", () => {
    const base = collectPinnedVersions(
      JSON.stringify({
        dependencies: {
          "agent-cli-kernel":
            "github:nathanvale/agent-cli-kernel#64e0faa68197d701c36444dc10335408684e6514",
        },
        devDependencies: {
          fallow: "3.51.0",
          typescript: "npm:@typescript/typescript6@6.0.2",
        },
      }),
      "package.json",
    );
    const current = collectPinnedVersions(
      JSON.stringify({
        dependencies: {
          "agent-cli-kernel":
            "github:nathanvale/agent-cli-kernel#64e0faa68197d701c36444dc10335408684e6514",
        },
        devDependencies: {
          fallow: "3.52.0",
          typescript: "npm:@typescript/typescript6@6.0.2",
          "@typescript/native": "npm:typescript@7.1.0-beta",
        },
      }),
      "package.json",
    );
    expect(base.ok).toBe(true);
    expect(current.ok).toBe(true);
    if (!base.ok || !current.ok) return;
    expect(diffNewVersions(base.versions, current.versions)).toEqual([
      { name: "fallow", version: "3.52.0", sources: ["package.json"] },
      { name: "typescript", version: "7.1.0-beta", sources: ["package.json"] },
    ]);
  });

  test("lookupPackageTimes reads recorded publish times and reports package errors", async () => {
    const dir = testFolder("release-age-wait-seam-");
    folders.push(dir);
    const file = join(dir, "times.json");
    writeFileSync(
      file,
      JSON.stringify({
        fallow: { "3.52.0": "2026-12-01T15:09:00.000Z" },
        broken: { error: "503 Service Unavailable" },
      }),
    );
    const found = await lookupPackageTimes(["fallow", "broken", "absent"], {
      RELEASE_AGE_WAIT_TIMES_FILE: file,
    });
    expect(found.get("fallow")).toEqual({
      ok: true,
      times: { "3.52.0": "2026-12-01T15:09:00.000Z" },
    });
    expect(found.get("broken")).toEqual({
      ok: false,
      detail: "broken: 503 Service Unavailable",
    });
    expect(found.get("absent")).toEqual({ ok: true, times: {} });
  });
});
