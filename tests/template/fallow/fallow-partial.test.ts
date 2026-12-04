import { describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  formatPartialRefusal,
  isPartialMismatch,
  type PartialSubject,
  readPartialSubjects,
  withPartialRefusal,
} from "../../../generated-repository/scripts/check-fallow.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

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

function expectFormattedSubjects(
  text: string,
  expected: readonly PartialSubject[],
): void {
  if (expected.length === 0) {
    expect(text).toContain("--format json");
    expect(text).toContain("semantic.status");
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
        "Repair: use the export or stop exporting it, then run the check again.\n",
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

describe("detecting a completeness mismatch refusal", () => {
  test("matches Fallow JSON and human completeness refusals", () => {
    expect(
      isPartialMismatch({
        code: 2,
        stdout:
          '{"error":true,"message":"baseline analysis identity is incompatible in: completeness. Regenerate it with: fallow dead-code --type-aware --save-baseline recorded-hits/fallow-dead-code.json","exit_code":2}\n',
        stderr: "",
      }),
    ).toBe(true);
    expect(
      isPartialMismatch({
        code: 2,
        stdout:
          '{"error":true,"message":"baseline analysis identity is incompatible in: capabilities, completeness. Regenerate it.","exit_code":2}\n',
        stderr: "",
      }),
    ).toBe(true);
    expect(
      isPartialMismatch({
        code: 2,
        stdout: "",
        stderr:
          "Error: baseline analysis identity is incompatible in: completeness. Regenerate it with: fallow dead-code --type-aware --save-baseline /tmp/tree/recorded-hits/fallow-dead-code.json\n",
      }),
    ).toBe(true);
  });

  test("rejects passing runs, other baseline incompatibilities, and normal findings", () => {
    expect(
      isPartialMismatch({
        code: 0,
        stdout:
          '{"error":true,"message":"baseline analysis identity is incompatible in: completeness."}',
        stderr: "",
      }),
    ).toBe(false);
    expect(
      isPartialMismatch({
        code: 2,
        stdout:
          '{"error":true,"message":"baseline analysis identity is incompatible in: project_config_hash. Regenerate it.","exit_code":2}\n',
        stderr: "",
      }),
    ).toBe(false);
    expect(
      isPartialMismatch({
        code: 2,
        stdout: "",
        stderr:
          "Error: baseline analysis identity is incompatible in: capabilities.\n",
      }),
    ).toBe(false);
    expect(
      isPartialMismatch({
        code: 1,
        stdout:
          '{"kind":"dead-code","unused_exports":[{"export_name":"completeness"}]}',
        stderr: "",
      }),
    ).toBe(false);
    expect(
      isPartialMismatch({
        code: 2,
        stdout: "{malformed",
        stderr: "some other error",
      }),
    ).toBe(false);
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
});
