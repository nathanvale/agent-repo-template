import { expect, test } from "bun:test";
import { ruleHits, templateSourceFile } from "../../support/template-lint.ts";

const RULE_ID = "@typescript-eslint/consistent-type-assertions";
const PATHS = [
  templateSourceFile,
  "scripts/check-file-size.ts",
  "tests/template/doctor/doctor.test.ts",
] as const;

const REFUSED_CASES = [
  [
    "as assertion",
    "type Foo = { readonly name: string };\nexport const read = (value: unknown) => value as Foo;\n",
    [2],
  ],
  [
    "angle-bracket assertion",
    "type Foo = { readonly name: string };\nexport const read = (value: unknown) => <Foo>value;\n",
    [2],
  ],
  [
    "double cast",
    "type Foo = { readonly name: string };\nexport const read = (value: number) => value as unknown as Foo;\n",
    [2, 2],
  ],
] as const;

const ADMITTED_CODE =
  'export const values = { status: "ok", items: ["a", "b"] } as const;\n';

test("consistent-type-assertions refuses as, angle-bracket, and double-cast assertions across src/, scripts/, and tests/", async () => {
  for (const filePath of PATHS) {
    for (const [label, code, expectedLines] of REFUSED_CASES) {
      const found = await ruleHits(RULE_ID, filePath, code);
      expect(
        found.map(({ line }) => line),
        `${filePath} (${label})`,
      ).toEqual([...expectedLines]);
    }
  }
});

test("consistent-type-assertions admits as const across src/, scripts/, and tests/", async () => {
  for (const filePath of PATHS) {
    const found = await ruleHits(RULE_ID, filePath, ADMITTED_CODE);
    expect(found, filePath).toEqual([]);
  }
});
