import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  formatPartialRefusal,
  isPartialMismatch,
  type PartialSubject,
  readPartialSubjects,
} from "../../../generated-repository/scripts/check-fallow.ts";

const fixturePath = join(import.meta.dir, "fallow-partial-fixture.json");
const fixtureJson = readFileSync(fixturePath, "utf8");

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
    const counts = [0, 1, 2, 5];
    const reasons = [
      "dynamic-behavior",
      "blocking-diagnostics",
      "unsupported-syntax",
    ];
    for (const count of counts) {
      const expected: PartialSubject[] = [];
      const unusedExports: unknown[] = [];
      const candidateDecisions: unknown[] = [];

      for (let index = 0; index < count; index += 1) {
        const subject: PartialSubject = {
          path: `src/mod-${index}/item.ts`,
          line: (index + 1) * 7,
          exportedName: `symbol${index}`,
          reasonCode: reasons[index % reasons.length] ?? "dynamic-behavior",
          explanation: `symbol${index} retained due to ${reasons[index % reasons.length] ?? "dynamic-behavior"}.`,
        };
        expected.push(subject);
        const semantic = {
          status: "partial",
          reason_code: subject.reasonCode,
          explanation: subject.explanation,
          subject: {
            path: subject.path,
            line: subject.line,
            exported_name: subject.exportedName,
          },
        };
        if (index % 2 === 0) unusedExports.push({ semantic });
        candidateDecisions.push(semantic);
      }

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
      candidateDecisions.push({
        status: "unresolved",
        reason_code: "unknown-symbol",
        explanation: "unresolved should be ignored",
        subject: {
          path: "src/unresolved.ts",
          line: 4,
          exported_name: "unresolvedSymbol",
        },
      });

      const directReport = JSON.stringify({
        unused_exports: unusedExports,
        _meta: { type_aware: { candidate_decisions: candidateDecisions } },
      });
      const nestedReport = JSON.stringify({
        dead_code: { unused_exports: unusedExports },
        _meta: {
          check: { type_aware: { candidate_decisions: candidateDecisions } },
        },
      });

      for (const report of [directReport, nestedReport]) {
        const parsed = readPartialSubjects(report);
        expect(parsed).toEqual(expected);
        const text = formatPartialRefusal(parsed);
        if (count === 0) {
          expect(text).toContain("--format json");
          expect(text).toContain("semantic.status");
        } else {
          for (const item of expected) {
            expect(text).toContain(
              `${item.path}:${item.line} ${item.exportedName}: ${item.reasonCode}. ${item.explanation}`,
            );
          }
          expect(text).toContain(
            "Repair: use the export or stop exporting it, then run the check again.",
          );
        }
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
});
