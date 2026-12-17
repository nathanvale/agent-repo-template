import { describe, expect, test } from "bun:test";
import type { MiseVersionResult } from "../../../../scripts/mise-adapter.ts";
import { miseVersionLiteral } from "../../../support/mise-fixture.ts";
import {
  evaluateMiseVersionGate,
  runWithMiseVersionGate,
} from "../../../support/mise-version-gate.ts";

function fakeVersionSource(result: MiseVersionResult) {
  return { version: () => result };
}

describe("mise version gate", () => {
  const recordedOutput = "2026.11.13 linux-arm64 (2026-11-23)";

  test("equal versions run the comparison under CI and outside CI", async () => {
    for (const env of [{ CI: "true" }, {}]) {
      let ranVersion: string | undefined;
      let skipReported = false;
      const outcome = await runWithMiseVersionGate(
        {
          mise: fakeVersionSource({
            kind: "ok",
            version: miseVersionLiteral("2026.11.13"),
          }),
          cwd: "/virtual",
          env,
          recordedVersionOutput: recordedOutput,
          reportSkip: () => {
            skipReported = true;
          },
        },
        (version) => {
          ranVersion = version;
        },
      );
      expect(outcome).toEqual({
        kind: "ran",
        version: miseVersionLiteral("2026.11.13"),
      });
      expect(ranVersion).toBe("2026.11.13");
      expect(skipReported).toBe(false);
    }
  });

  test("unequal versions under CI fail naming both versions and a Repair", async () => {
    let ran = false;
    let caught: unknown;
    try {
      await runWithMiseVersionGate(
        {
          mise: fakeVersionSource({
            kind: "ok",
            version: miseVersionLiteral("2026.11.10"),
          }),
          cwd: "/virtual",
          env: { CI: "true" },
          recordedVersionOutput: recordedOutput,
        },
        () => {
          ran = true;
        },
      );
    } catch (error) {
      caught = error;
    }
    expect(ran).toBe(false);
    expect(caught).toBeInstanceOf(Error);
    const message = caught instanceof Error ? caught.message : "";
    expect(message).toContain("2026.11.10");
    expect(message).toContain("2026.11.13");
    expect(message).toContain("Repair:");
    expect(message).toContain("bun run record:mise-contract");
    expect(message).toContain("workflow pin");
  });

  test("unequal versions outside CI skip with a visible reason naming both versions and a Repair", async () => {
    let ran = false;
    const reported: string[] = [];
    const outcome = await runWithMiseVersionGate(
      {
        mise: fakeVersionSource({
          kind: "ok",
          version: miseVersionLiteral("2026.11.10"),
        }),
        cwd: "/virtual",
        env: {},
        recordedVersionOutput: recordedOutput,
        reportSkip: (reason) => {
          reported.push(reason);
        },
      },
      () => {
        ran = true;
      },
    );
    expect(ran).toBe(false);
    expect(outcome.kind).toBe("skipped");
    if (outcome.kind !== "skipped") return;
    expect(reported).toEqual([outcome.reason]);
    expect(outcome.reason).toContain("2026.11.10");
    expect(outcome.reason).toContain("2026.11.13");
    expect(outcome.reason).toContain("Repair:");
    expect(outcome.reason).toContain("bun run record:mise-contract");
    expect(outcome.reason).toContain("workflow pin");
  });

  test("non-ok version probe fails under CI and skips outside CI with a named reason", () => {
    const probes: readonly [MiseVersionResult, string][] = [
      [{ kind: "missing" }, "not installed"],
      [
        { kind: "invalid-version", firstLine: "garbage" },
        'unparseable mise --version "garbage"',
      ],
      [
        {
          kind: "timed-out",
          command: "mise --version",
          limitMilliseconds: 1000,
        },
        "timed out after 1000 ms",
      ],
      [
        { kind: "exited", exitCode: 2, stderrFirstLine: "boom" },
        "exited 2 (boom)",
      ],
    ];
    for (const [probe, detail] of probes) {
      const ciVerdict = evaluateMiseVersionGate({
        mise: fakeVersionSource(probe),
        cwd: "/virtual",
        env: { CI: "true" },
        recordedVersionOutput: recordedOutput,
      });
      expect(ciVerdict.kind).toBe("fail");
      if (ciVerdict.kind === "fail") {
        expect(ciVerdict.message).toContain(detail);
        expect(ciVerdict.message).toContain("2026.11.13");
        expect(ciVerdict.message).toContain("Repair:");
      }

      const localVerdict = evaluateMiseVersionGate({
        mise: fakeVersionSource(probe),
        cwd: "/virtual",
        env: {},
        recordedVersionOutput: recordedOutput,
      });
      expect(localVerdict.kind).toBe("skip");
      if (localVerdict.kind === "skip") {
        expect(localVerdict.reason).toContain(detail);
        expect(localVerdict.reason).toContain("2026.11.13");
        expect(localVerdict.reason).toContain("Repair:");
      }
    }
  });

  test("property-style class: across version pairs, equal pairs run and unequal pairs fail under CI or skip outside CI naming both versions", () => {
    const versions = ["2026.9.0", "2026.11.10", "2026.11.13", "2027.1.0"];
    for (const installed of versions) {
      for (const recorded of versions) {
        const mise = fakeVersionSource({
          kind: "ok",
          version: miseVersionLiteral(installed),
        });
        const ciVerdict = evaluateMiseVersionGate({
          mise,
          cwd: "/virtual",
          env: { CI: "1" },
          recordedVersionOutput: `${recorded} linux-arm64 (2026-11-23)`,
        });
        const localVerdict = evaluateMiseVersionGate({
          mise,
          cwd: "/virtual",
          env: { CI: "" },
          recordedVersionOutput: `${recorded} linux-arm64 (2026-11-23)`,
        });
        if (installed === recorded) {
          expect(ciVerdict).toEqual({
            kind: "run",
            version: miseVersionLiteral(installed),
          });
          expect(localVerdict).toEqual({
            kind: "run",
            version: miseVersionLiteral(installed),
          });
        } else {
          expect(ciVerdict.kind).toBe("fail");
          if (ciVerdict.kind === "fail") {
            expect(ciVerdict.message).toContain(installed);
            expect(ciVerdict.message).toContain(recorded);
          }
          expect(localVerdict.kind).toBe("skip");
          if (localVerdict.kind === "skip") {
            expect(localVerdict.reason).toContain(installed);
            expect(localVerdict.reason).toContain(recorded);
          }
        }
      }
    }
  });

  test("ciEnv controls CI fail vs local skip independently of the mise probe env", () => {
    let seenProbeEnv: Record<string, string | undefined> | undefined;
    const mise = {
      version: (options: {
        readonly env?: Record<string, string | undefined> | undefined;
      }) => {
        seenProbeEnv = { ...options.env };
        return {
          kind: "ok" as const,
          version: miseVersionLiteral("2026.11.10"),
        };
      },
    };
    const ciVerdict = evaluateMiseVersionGate({
      mise,
      cwd: "/virtual",
      env: { PATH: "/virtual/bin" },
      ciEnv: { CI: "true" },
      recordedVersionOutput: recordedOutput,
    });
    expect(ciVerdict.kind).toBe("fail");
    expect(seenProbeEnv?.CI).toBeUndefined();

    const localVerdict = evaluateMiseVersionGate({
      mise,
      cwd: "/virtual",
      env: { PATH: "/virtual/bin" },
      ciEnv: {},
      recordedVersionOutput: recordedOutput,
    });
    expect(localVerdict.kind).toBe("skip");
  });
});
