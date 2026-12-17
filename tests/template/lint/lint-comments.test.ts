import { afterEach, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  loadBiomeGroups,
  loadFallowTargets,
} from "../../../config/comment-markers.mjs";
import {
  commentCases,
  commentRepairs,
  directiveCases,
} from "../../support/lint-comment-cases.ts";
import {
  hits,
  messages,
  templateSourceFile,
} from "../../support/template-lint.ts";
import { testFolder } from "../../support/test-folder.ts";

const created: string[] = [];
afterEach(() => {
  for (const dir of created.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const REPAIR =
  "say this in code (a clearer name, a type, a test title, or a lint rule whose message states the constraint), then delete the comment.";

for (const [filePath, code, lines] of [...commentCases, ...directiveCases])
  test(`no-comments ${lines.length > 0 ? "refuses" : "admits"} ${JSON.stringify(code)} in ${filePath}`, async () => {
    const found = (await messages(filePath, code)).filter(
      ({ ruleId }) => ruleId === null || ruleId === "repository/no-comments",
    );
    expect([...new Set(found.map(({ line }) => line))]).toEqual([...lines]);
    expect(
      found.filter(
        ({ ruleId, message }) => ruleId && !message.includes(REPAIR),
      ),
    ).toEqual([]);
  });

for (const [code, repair] of commentRepairs)
  test(`no-comments tells the agent to ${repair} for ${JSON.stringify(code)}`, async () => {
    const found = await hits("no-comments", templateSourceFile, code);
    expect(found.map(({ message }) => message.includes(repair))).toEqual([
      true,
    ]);
  });

test.each(["tests/fixtures/cli.ts.txt", "config/template-rules.d.mts"])(
  "no-comments refuses a comment in %s, which the template lints",
  async (filePath) => {
    const found = await messages(filePath, "// Note.\nexport {};\n");
    expect(found.map(({ ruleId, line }) => [ruleId, line])).toEqual([
      ["repository/no-comments", 1],
    ]);
  },
);

test("loadFallowTargets ignores non-string non-null suppress_comment while admitting null", () => {
  const dir = testFolder("fallow-targets-");
  created.push(dir);
  const registryPath = join(dir, "issue-registry.json");
  writeFileSync(
    registryPath,
    JSON.stringify({
      issue_types: [
        { id: "null-suppressed", suppress_comment: null, registry_index: 1 },
        { id: "numeric-suppressed", suppress_comment: 42, registry_index: 2 },
        { id: "boolean-suppressed", suppress_comment: true, registry_index: 3 },
        { id: "object-suppressed", suppress_comment: {}, registry_index: 4 },
        {
          id: "comment-suppressed",
          suppress_comment: "// fallow-ignore-next-line comment-suppressed",
          registry_index: 5,
        },
      ],
    }),
  );
  const targets = loadFallowTargets(registryPath);
  expect(targets.has("null-suppressed")).toBe(true);
  expect(targets.has("comment-suppressed")).toBe(true);
  expect(targets.has("numeric-suppressed")).toBe(false);
  expect(targets.has("boolean-suppressed")).toBe(false);
  expect(targets.has("object-suppressed")).toBe(false);
});

test("loadBiomeGroups resolves schema oneOf including null SeverityOrCorrectness variants", () => {
  const dir = testFolder("biome-schema-");
  created.push(dir);
  const schemaPath = join(dir, "configuration_schema.json");
  writeFileSync(
    schemaPath,
    JSON.stringify({
      $defs: {
        RulePlain: { type: "string" },
        Correctness: {
          type: "object",
          properties: {
            noUnusedVariables: {
              oneOf: [{ type: "null" }, { $ref: "#/$defs/RulePlain" }],
            },
          },
        },
        SeverityOrCorrectness: {
          oneOf: [{ type: "null" }, { $ref: "#/$defs/Correctness" }],
        },
        Rules: {
          type: "object",
          properties: {
            correctness: { $ref: "#/$defs/SeverityOrCorrectness" },
          },
        },
        SourceActions: {
          type: "object",
          properties: {
            organizeImports: {
              oneOf: [{ type: "null" }, { $ref: "#/$defs/RulePlain" }],
            },
          },
        },
        Actions: {
          type: "object",
          properties: {
            source: {
              oneOf: [{ type: "null" }, { $ref: "#/$defs/SourceActions" }],
            },
          },
        },
      },
    }),
  );
  const groups = loadBiomeGroups(schemaPath);
  expect(groups.has("lint/correctness")).toBe(true);
  expect(groups.has("lint/correctness/noUnusedVariables")).toBe(true);
  expect(groups.has("assist/source/organizeImports")).toBe(true);
});
