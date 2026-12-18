import { expect, test } from "bun:test";
import { syntaxLintRuleHits } from "../../support/template-lint.ts";

const rule = "repository/repair-through-refusal-line";

test("repair-through-refusal-line refuses a string or template literal holding Repair: in src/ and scripts/", async () => {
  const cases = [
    ["src/probe/probe.ts", 'export const msg = "Failed. Repair: rerun it.";\n'],
    [
      "scripts/probe.ts",
      "export const msg = `Failed at ${1}. Repair: rerun it.`;\n",
    ],
  ] as const;
  for (const [filePath, source] of cases) {
    const hits = await syntaxLintRuleHits(rule, filePath, source);
    expect(hits.map(({ line }) => line)).toEqual([1]);
    expect(hits[0]?.message).toContain("refusalLine");
  }
});

test("repair-through-refusal-line admits Repair: in refusal-entry.ts and in tests/", async () => {
  const admitted = [
    [
      "scripts/refusal-entry.ts",
      'export const msg = "Failed. Repair: rerun it.";\n',
    ],
    [
      "tests/template/probe.test.ts",
      'export const msg = "Failed. Repair: rerun it.";\n',
    ],
  ] as const;
  for (const [filePath, source] of admitted) {
    expect(await syntaxLintRuleHits(rule, filePath, source)).toEqual([]);
  }
});
