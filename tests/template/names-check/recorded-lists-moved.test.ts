import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { recordedAdditionProblems } from "../../../scripts/glossary-additions.ts";
import {
  recordedHitsFile,
  recordedUnusedTermsFile,
} from "../../../scripts/glossary.ts";
import { git } from "../../support/git-fixture.ts";
import { namesCheckFixture, put } from "./names-check-fixture.ts";

const { emptyRepository } = namesCheckFixture();
const health = (identities: object, extra: object = {}) => ({
  kind: "health",
  finding_counts: {},
  identity_finding_counts: identities,
  runtime_coverage_findings: [],
  target_keys: [],
  ...extra,
});
const codeWeight = {
  "src/cli-error.ts\u0000codeWeight": { complexity_critical: { count: 1 } },
};

test("a list that moved into recorded-hits is compared with the list at its old path", () => {
  const moves: [string, string, unknown, unknown][] = [
    [
      "recorded-hits/file-size.json",
      "scripts/file-size-recorded-hits.json",
      { "docs/a.md": { lifetime: "standing", reason: "r" } },
      { "docs/b.md": { lifetime: "standing", reason: "r" } },
    ],
    [
      "recorded-hits/fallow-health.json",
      "fallow-health-recorded-hits.json",
      health({}),
      health(codeWeight),
    ],
  ];
  for (const [file, former, landed, grown] of moves) {
    const root = emptyRepository();
    put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
    put(root, recordedUnusedTermsFile, JSON.stringify({ terms: [] }));
    put(root, former, JSON.stringify(landed));
    git(root, "add", "--", recordedHitsFile, recordedUnusedTermsFile, former);
    git(root, "commit", "--quiet", "-m", "landed");
    git(root, "rm", "--quiet", former);
    put(root, file, JSON.stringify(landed));
    const read = (path: string) =>
      existsSync(join(root, path))
        ? readFileSync(join(root, path), "utf8")
        : undefined;
    expect(recordedAdditionProblems(root, "HEAD", read)).toEqual([]);
    put(root, file, JSON.stringify(grown));
    expect(recordedAdditionProblems(root, "HEAD", read)).toHaveLength(1);
  }
});

test("the health list accepts the file_lines_categories key that Fallow 3.52.0 saves", () => {
  const root = emptyRepository();
  const file = "recorded-hits/fallow-health.json";
  put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
  put(root, recordedUnusedTermsFile, JSON.stringify({ terms: [] }));
  put(root, file, JSON.stringify(health({})));
  git(root, "add", "--", recordedHitsFile, recordedUnusedTermsFile, file);
  git(root, "commit", "--quiet", "-m", "landed");
  put(root, file, JSON.stringify(health({}, { file_lines_categories: true })));
  expect(
    recordedAdditionProblems(root, "HEAD", (path) =>
      existsSync(join(root, path))
        ? readFileSync(join(root, path), "utf8")
        : undefined,
    ),
  ).toEqual([]);
});
