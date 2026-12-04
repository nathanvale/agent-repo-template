import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  classifyPartialRefusal,
  fallowSpawnResult,
  formatPartialRefusal,
  type PartialSubject,
  readPartialSubjects,
  runFallowCheck,
  withPartialRefusal,
} from "../../../generated-repository/scripts/check-fallow.ts";
import { runFallowGate } from "../../../generated-repository/scripts/check-fallow-gate.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git, initRepository } from "../../support/git-fixture.ts";

const folder = ownedFolders();

const fixturePath = join(import.meta.dir, "fallow-partial-fixture.json");
const fixtureJson = readFileSync(fixturePath, "utf8");

const syntheticReasons = [
  "dynamic-behavior",
  "blocking-diagnostics",
  "unsupported-syntax",
];

function syntheticSubjects(count: number): PartialSubject[] {
  return Array.from({ length: count }, (_, index) => {
    const reasonCode =
      syntheticReasons[index % syntheticReasons.length] ?? "dynamic-behavior";
    return {
      path: `src/mod-${index}/item.ts`,
      line: (index + 1) * 7,
      exportedName: `symbol${index}`,
      reasonCode,
      explanation: `symbol${index} retained due to ${reasonCode}.`,
    };
  });
}

function syntheticReports(subjects: readonly PartialSubject[]): string[] {
  const toSemantic = (subject: PartialSubject) => ({
    status: "partial",
    reason_code: subject.reasonCode,
    explanation: subject.explanation,
    subject: {
      path: subject.path,
      line: subject.line,
      exported_name: subject.exportedName,
    },
  });
  const unusedExports: unknown[] = subjects
    .filter((_, index) => index % 2 === 0)
    .map((subject) => ({ semantic: toSemantic(subject) }));
  unusedExports.push({
    semantic: {
      status: "complete",
      reason_code: "none",
      explanation: "complete export should be ignored",
      subject: {
        path: "src/complete.ts",
        line: 3,
        exported_name: "completeSymbol",
      },
    },
  });
  const candidateDecisions: unknown[] = [
    ...subjects.map(toSemantic),
    {
      status: "unresolved",
      reason_code: "unknown-symbol",
      explanation: "unresolved should be ignored",
      subject: {
        path: "src/unresolved.ts",
        line: 4,
        exported_name: "unresolvedSymbol",
      },
    },
  ];
  return [
    JSON.stringify({
      unused_exports: unusedExports,
      _meta: { type_aware: { candidate_decisions: candidateDecisions } },
    }),
    JSON.stringify({
      dead_code: { unused_exports: unusedExports },
      _meta: {
        check: { type_aware: { candidate_decisions: candidateDecisions } },
      },
    }),
  ];
}

const doNotRegenerateNotice =
  "Do not regenerate the recorded hits for this refusal: that records the finding instead of fixing it.";

function expectFormattedSubjects(
  text: string,
  expected: readonly PartialSubject[],
): void {
  if (expected.length === 0) {
    expect(text).toContain("--format json");
    expect(text).toContain("semantic.status");
    expect(text).toContain(doNotRegenerateNotice);
    return;
  }
  for (const item of expected) {
    expect(text).toContain(
      `${item.path}:${item.line} ${item.exportedName}: ${item.reasonCode}. ${item.explanation}`,
    );
  }
  expect(text).toContain(
    "Repair: use the export or stop exporting it, then run the check again.",
  );
  expect(text).toContain(doNotRegenerateNotice);
}

describe("reading partial subjects from Fallow JSON", () => {
  test("reads the partial subject from the recorded Fallow 3.52.0 fixture", () => {
    const subjects = readPartialSubjects(fixtureJson);
    expect(subjects).toEqual([
      {
        path: "src/shared/surface-profile.ts",
        line: 9,
        exportedName: "defaultSurfaceRootProfile",
        reasonCode: "dynamic-behavior",
        explanation:
          "defaultSurfaceRootProfile is retained because dynamic runtime behavior makes deletion unsafe in tsconfig.json.",
      },
    ]);
    const formatted = formatPartialRefusal(subjects);
    expect(formatted).toBe(
      "src/shared/surface-profile.ts:9 defaultSurfaceRootProfile: dynamic-behavior. defaultSurfaceRootProfile is retained because dynamic runtime behavior makes deletion unsafe in tsconfig.json.\n" +
        "Repair: use the export or stop exporting it, then run the check again.\n" +
        `${doNotRegenerateNotice}\n`,
    );
  });

  test("formats a fallback Repair line when no partial subject appears in the JSON", () => {
    expect(readPartialSubjects('{"unused_exports":[]}')).toEqual([]);
    const formatted = formatPartialRefusal([]);
    expect(formatted).toContain("Repair:");
    expect(formatted).toContain("--format json");
    expect(formatted).toContain("semantic.status");
  });

  test("returns no subjects for malformed or non-object JSON", () => {
    for (const bad of ["", "{not json", "null", "[]", "42", '"text"']) {
      expect(readPartialSubjects(bad)).toEqual([]);
    }
  });

  test("property check across generated Fallow JSON shapes extracts and deduplicates every partial subject", () => {
    for (const count of [0, 1, 2, 5]) {
      const expected = syntheticSubjects(count);
      for (const report of syntheticReports(expected)) {
        const parsed = readPartialSubjects(report);
        expect(parsed).toEqual(expected);
        expectFormattedSubjects(formatPartialRefusal(parsed), expected);
      }
    }
  });
});

describe("classifying a partial refusal", () => {
  test("matches Fallow JSON and human completeness, capabilities, and type-aware-require gate refusals", () => {
    expect(
      classifyPartialRefusal({
        code: 2,
        stdout:
          '{"error":true,"message":"baseline analysis identity is incompatible in: completeness. Regenerate it with: fallow dead-code --type-aware --save-baseline recorded-hits/fallow-dead-code.json","exit_code":2}\n',
        stderr: "",
      }),
    ).toBe("completeness");
    expect(
      classifyPartialRefusal({
        code: 2,
        stdout:
          '{"error":true,"message":"baseline analysis identity is incompatible in: capabilities, completeness. Regenerate it.","exit_code":2}\n',
        stderr: "",
      }),
    ).toBe("completeness");
    expect(
      classifyPartialRefusal({
        code: 2,
        stdout: "",
        stderr:
          "Error: baseline analysis identity is incompatible in: completeness. Regenerate it with: fallow dead-code --type-aware --save-baseline /tmp/tree/recorded-hits/fallow-dead-code.json\n",
      }),
    ).toBe("completeness");
    expect(
      classifyPartialRefusal({
        code: 2,
        stdout: "",
        stderr:
          "Error: baseline analysis identity is incompatible in: capabilities.\n",
      }),
    ).toBe("capabilities");
    expect(
      classifyPartialRefusal({
        code: 1,
        stdout:
          '{"kind":"combined","gate_outcomes":{"type-aware-require":{"status":"fail","enforced":true}}}\n',
        stderr: "[X] Exit code 1: gate type-aware-require failed.\n",
      }),
    ).toBe("type-aware-gate");
  });

  test("rejects passing runs, other baseline incompatibilities, and normal findings", () => {
    expect(
      classifyPartialRefusal({
        code: 0,
        stdout:
          '{"error":true,"message":"baseline analysis identity is incompatible in: completeness."}',
        stderr: "",
      }),
    ).toBe("none");
    expect(
      classifyPartialRefusal({
        code: 2,
        stdout:
          '{"error":true,"message":"baseline analysis identity is incompatible in: project_config_hash. Regenerate it.","exit_code":2}\n',
        stderr: "",
      }),
    ).toBe("none");
    expect(
      classifyPartialRefusal({
        code: 1,
        stdout:
          '{"kind":"dead-code","unused_exports":[{"export_name":"completeness"}]}',
        stderr: "",
      }),
    ).toBe("none");
    expect(
      classifyPartialRefusal({
        code: 2,
        stdout: "{malformed",
        stderr: "some other error",
      }),
    ).toBe("none");
  });

  test("preserves Fallow refusal with fallback Repair when JSON probe has no partial subjects, and leaves non-completeness refusals unchanged", () => {
    const root = folder("fallow-partial-probe-");
    const fakeFallow = join(root, "fake-fallow.sh");
    writeFileSync(
      fakeFallow,
      "#!/bin/sh\nprintf '%s\\n' '{\"unused_exports\":[]}'\nexit 1\n",
    );
    chmodSync(fakeFallow, 0o755);

    const refusal = {
      code: 2,
      stdout:
        '{"error":true,"message":"baseline analysis identity is incompatible in: completeness. Regenerate it.","exit_code":2}\n',
      stderr: "",
    };
    const explained = withPartialRefusal(fakeFallow, root, refusal);
    expect(explained.code).toBe(2);
    expect(explained.stdout).toBe(refusal.stdout);
    expect(explained.stderr).toContain("Repair:");
    expect(explained.stderr).toContain("--format json");
    expect(explained.stderr).toContain("semantic.status");

    const otherRefusal = {
      code: 1,
      stdout: '{"kind":"dead-code","unused_exports":[{"export_name":"x"}]}\n',
      stderr: "unused export found\n",
    };
    expect(withPartialRefusal(fakeFallow, root, otherRefusal)).toEqual(
      otherRefusal,
    );
  });

  test("prepends partial subject and Repair before Fallow stderr, explains capabilities with partial analysis, and explains type-aware-require gate failure", () => {
    const root = folder("fallow-partial-ordering-");
    const partialProbe = join(root, "partial-probe.sh");
    writeFileSync(
      partialProbe,
      `#!/bin/sh\ncat ${JSON.stringify(fixturePath)}\nexit 1\n`,
    );
    chmodSync(partialProbe, 0o755);

    const completeProbe = join(root, "complete-probe.sh");
    writeFileSync(
      completeProbe,
      '#!/bin/sh\nprintf \'%s\\n\' \'{"unused_exports":[],"_meta":{"type_aware":{"identity":{"completeness":"complete"}}}}\'\nexit 0\n',
    );
    chmodSync(completeProbe, 0o755);

    const subjectLine =
      "src/shared/surface-profile.ts:9 defaultSurfaceRootProfile: dynamic-behavior. defaultSurfaceRootProfile is retained because dynamic runtime behavior makes deletion unsafe in tsconfig.json.";

    const completenessHuman = {
      code: 2,
      stdout: "",
      stderr:
        "Error: baseline analysis identity is incompatible in: completeness. Regenerate it with: fallow dead-code --type-aware --save-baseline recorded-hits/fallow-dead-code.json\n",
    };
    const explainedHuman = withPartialRefusal(
      partialProbe,
      root,
      completenessHuman,
    );
    expect(explainedHuman.stderr).toContain(subjectLine);
    expect(explainedHuman.stderr).toContain(doNotRegenerateNotice);
    expect(explainedHuman.stderr.indexOf(subjectLine)).toBeLessThan(
      explainedHuman.stderr.indexOf("Regenerate it with:"),
    );
    expect(explainedHuman.stderr.indexOf(doNotRegenerateNotice)).toBeLessThan(
      explainedHuman.stderr.indexOf("Regenerate it with:"),
    );

    const capabilitiesRefusal = {
      code: 2,
      stdout:
        '{"error":true,"message":"baseline analysis identity is incompatible in: capabilities. Regenerate it with: fallow dead-code --type-aware --save-baseline recorded-hits/fallow-dead-code.json","exit_code":2}\n',
      stderr: "",
    };
    const explainedCapabilities = withPartialRefusal(
      partialProbe,
      root,
      capabilitiesRefusal,
    );
    expect(explainedCapabilities.stderr).toContain(subjectLine);
    expect(explainedCapabilities.stderr).toContain(doNotRegenerateNotice);

    expect(
      withPartialRefusal(completeProbe, root, capabilitiesRefusal),
    ).toEqual(capabilitiesRefusal);

    const gateFailure = {
      code: 1,
      stdout: JSON.stringify({
        kind: "combined",
        gate_outcomes: {
          "type-aware-require": { status: "fail", enforced: true },
        },
        _meta: {
          check: {
            type_aware: {
              candidate_decisions: [
                {
                  status: "partial",
                  reason_code: "dynamic-behavior",
                  explanation:
                    "defaultSurfaceRootProfile is retained because dynamic runtime behavior makes deletion unsafe in tsconfig.json.",
                  subject: {
                    path: "src/shared/surface-profile.ts",
                    line: 9,
                    exported_name: "defaultSurfaceRootProfile",
                  },
                },
              ],
            },
          },
        },
      }),
      stderr: "[X] Exit code 1: gate type-aware-require failed.\n",
    };
    const explainedGate = withPartialRefusal(completeProbe, root, gateFailure);
    expect(explainedGate.stderr).toContain(subjectLine);
    expect(explainedGate.stderr).toContain(doNotRegenerateNotice);
    expect(explainedGate.stderr.indexOf(subjectLine)).toBeLessThan(
      explainedGate.stderr.indexOf("gate type-aware-require failed"),
    );
  });
});

describe("signal termination of Fallow", () => {
  function fixtureWithSignalKilledFallow(): string {
    const root = folder("fallow-signal-kill-");
    initRepository(root);
    const bin = join(root, "node_modules/.bin");
    mkdirSync(bin, { recursive: true });
    const fakeFallow = join(bin, "fallow");
    writeFileSync(fakeFallow, "#!/bin/sh\nkill -9 $$\n");
    chmodSync(fakeFallow, 0o755);
    commitIn(root, "base", {
      ".gitignore": "node_modules\n",
      "package.json": '{"name":"signal-fixture","private":true}\n',
    });
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    return root;
  }

  test("runFallowCheck exits non-zero and names the signal and Repair when Fallow is killed by SIGKILL", () => {
    const root = fixtureWithSignalKilledFallow();
    const result = runFallowCheck([], root);
    expect(result.code).toBe(137);
    expect(result.stderr).toContain("SIGKILL");
    expect(result.stderr).toContain("Repair:");
  });

  test("runFallowGate exits non-zero and names the signal and Repair when Fallow is killed by SIGKILL", () => {
    const root = fixtureWithSignalKilledFallow();
    const unstaged = runFallowGate([], root, () => undefined);
    expect(unstaged.code).toBe(137);
    expect(unstaged.stderr).toContain("SIGKILL");
    expect(unstaged.stderr).toContain("Repair:");

    const staged = runFallowGate(["--staged"], root, () => undefined);
    expect(staged.code).toBe(137);
    expect(staged.stderr).toContain("SIGKILL");
    expect(staged.stderr).toContain("Repair:");
  });

  test("fallowSpawnResult maps signals and null exit codes to non-zero codes with a Repair line", () => {
    const killed = fallowSpawnResult("quality:fallow", {
      stdout: "",
      stderr: "partial output\n",
      exitCode: null,
      signalCode: "SIGTERM",
    });
    expect(killed.code).toBe(143);
    expect(killed.stderr).toStartWith(
      "quality:fallow: Fallow was terminated by signal SIGTERM. Repair:",
    );
    expect(killed.stderr).toEndWith("partial output\n");

    const unknownSignal = fallowSpawnResult("quality:fallow", {
      stdout: "",
      stderr: "",
      exitCode: 0,
      signalCode: "SIGUNKNOWN",
    });
    expect(unknownSignal.code).toBe(2);
    expect(unknownSignal.stderr).toContain("SIGUNKNOWN");
    expect(unknownSignal.stderr).toContain("Repair:");

    const nullExit = fallowSpawnResult("quality:fallow:gate", {
      stdout: "",
      stderr: "",
      exitCode: null,
      signalCode: null,
    });
    expect(nullExit.code).toBe(2);
    expect(nullExit.stderr).toContain("without an exit code");
    expect(nullExit.stderr).toContain("Repair:");

    const normal = fallowSpawnResult("quality:fallow", {
      stdout: "ok",
      stderr: "",
      exitCode: 0,
      signalCode: null,
    });
    expect(normal).toEqual({ stdout: "ok", stderr: "", code: 0 });
  });
});
