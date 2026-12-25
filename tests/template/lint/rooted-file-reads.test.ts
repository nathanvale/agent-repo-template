import { expect, test } from "bun:test";
import {
  messages,
  ruleOn,
  syntaxLintRuleHits,
  templateSourceFile,
} from "../../support/template-lint.ts";

const sourceAndScriptPaths = [
  templateSourceFile,
  "scripts/check-file-size.ts",
] as const;

const ruleId = "repository/rooted-file-reads";

const expectedRepair =
  "Repair: read text with readRootedText from strict-text.ts, or bytes with readRootedFile from agent-cli-kernel/rooted-file; write with writeRootedFile, whose failed and unconfirmed results every caller must handle.";

const refusedCases: readonly (readonly [string, string])[] = [
  [
    "node:fs readFileSync",
    'import { readFileSync } from "node:fs";\nexport const read = (p: string) => readFileSync(p);',
  ],
  [
    "fs readFileSync",
    'import { readFileSync } from "fs";\nexport const read = (p: string) => readFileSync(p);',
  ],
  [
    "node:fs writeFileSync",
    'import { writeFileSync } from "node:fs";\nexport const save = (p: string, b: Uint8Array) => writeFileSync(p, b);',
  ],
  [
    "node:fs openSync",
    'import { openSync } from "node:fs";\nexport const open = (p: string) => openSync(p, "r");',
  ],
  [
    "node:fs copyFileSync",
    'import { copyFileSync } from "node:fs";\nexport const copy = (a: string, b: string) => copyFileSync(a, b);',
  ],
  [
    "node:fs createReadStream",
    'import { createReadStream } from "node:fs";\nexport const stream = (p: string) => createReadStream(p);',
  ],
  [
    "node:fs createWriteStream",
    'import { createWriteStream } from "node:fs";\nexport const stream = (p: string) => createWriteStream(p);',
  ],
  [
    "node:fs appendFileSync",
    'import { appendFileSync } from "node:fs";\nexport const add = (p: string, s: string) => appendFileSync(p, s);',
  ],
  [
    "node:fs callback readFile",
    'import { readFile } from "node:fs";\nexport const read = (p: string) => readFile(p, () => {});',
  ],
  [
    "node:fs callback writeFile",
    'import { writeFile } from "node:fs";\nexport const save = (p: string) => writeFile(p, "", () => {});',
  ],
  [
    "node:fs callback appendFile",
    'import { appendFile } from "node:fs";\nexport const add = (p: string) => appendFile(p, "", () => {});',
  ],
  [
    "node:fs/promises readFile",
    'import { readFile } from "node:fs/promises";\nexport const read = (p: string) => readFile(p);',
  ],
  [
    "node:fs/promises writeFile",
    'import { writeFile } from "node:fs/promises";\nexport const save = (p: string, b: Uint8Array) => writeFile(p, b);',
  ],
  [
    "node:fs/promises appendFile",
    'import { appendFile } from "node:fs/promises";\nexport const add = (p: string, s: string) => appendFile(p, s);',
  ],
  [
    "node:fs/promises open",
    'import { open } from "node:fs/promises";\nexport const handle = (p: string) => open(p, "r");',
  ],
  [
    "node:fs callback open",
    'import { open } from "node:fs";\nexport const handle = (p: string) => open(p, () => {});',
  ],
  ["Bun.file", "export const read = (p: string) => Bun.file(p);"],
  ["Bun.write", 'export const save = (p: string) => Bun.write(p, "data");'],
];

const bypassCases: readonly (readonly [string, string])[] = [
  [
    "aliased named import",
    'import { readFileSync as read } from "node:fs";\nexport const load = (p: string) => read(p);',
  ],
  [
    "unused aliased import",
    'import { readFileSync as read } from "node:fs";\nexport const fn = read;',
  ],
  [
    "dynamic import destructuring",
    'export async function load(p: string) {\n  const { readFileSync } = await import("node:fs");\n  return readFileSync(p);\n}',
  ],
  [
    "dynamic import destructuring without call",
    'export async function load() {\n  const { readFileSync } = await import("node:fs");\n  return readFileSync;\n}',
  ],
  [
    "default import member call",
    'import fs from "node:fs";\nexport const load = (p: string) => fs.readFileSync(p);',
  ],
  [
    "namespace import member call",
    'import * as fs from "node:fs";\nexport const load = (p: string) => fs.readFileSync(p);',
  ],
  [
    "namespace import promises member call",
    'import * as fs from "node:fs";\nexport const load = (p: string) => fs.promises.readFile(p);',
  ],
  [
    "computed member on Bun",
    'export const save = (p: string) => Bun["write"](p, "x");',
  ],
  [
    "globalThis.Bun.file",
    "export const load = (p: string) => globalThis.Bun.file(p);",
  ],
  [
    "destructured Bun.file",
    "const { file } = Bun;\nexport const load = (p: string) => file(p);",
  ],
  ["named re-export", 'export { readFileSync } from "node:fs";'],
  ["aliased re-export", 'export { readFile as read } from "node:fs/promises";'],
  ["star re-export", 'export * from "node:fs";'],
  ["namespace re-export", 'export * as files from "node:fs/promises";'],
  ["default re-export", 'export { default as files } from "node:fs";'],
  ["promises re-export", 'export { promises } from "node:fs";'],
  [
    "computed key destructuring without call",
    'import fs from "node:fs";\nconst { ["readFileSync"]: read } = fs;\nexport const fn = read;',
  ],
  [
    "constant computed key destructuring without call",
    'import fs from "node:fs";\nconst key = "readFileSync";\nconst { [key]: read } = fs;\nexport const fn = read;',
  ],
  [
    "nested destructuring without call",
    'import fs from "node:fs";\nconst {\n  promises: { readFile },\n} = fs;\nexport const fn = readFile;',
  ],
  [
    "nested destructuring with call",
    'import fs from "node:fs";\nconst {\n  promises: { readFile },\n} = fs;\nexport const load = (p: string) => readFile(p);',
  ],
  [
    "nested destructuring with a default",
    'import fs from "node:fs";\nconst { promises: { readFile } = fs.promises } = fs;\nexport const fn = readFile;',
  ],
  [
    "opener taken off a namespace",
    'import * as fs from "node:fs";\nexport const read = fs.readFileSync;',
  ],
  [
    "opener passed as an argument",
    'import fs from "node:fs";\nimport { promisify } from "node:util";\nexport const read = promisify(fs.readFile);',
  ],
  ["Bun opener taken without a call", "export const read = Bun.file;"],
  [
    "opener taken off a namespace, then called",
    'import fs from "node:fs";\nconst read = fs.readFileSync;\nexport const load = (p: string) => read(p);',
  ],
  [
    "sequence member call",
    'import fs from "node:fs";\nexport const text = (0, fs.readFileSync)("a");',
  ],
  ["sequence Bun call", 'export const file = (0, Bun.file)("a");'],
  [
    "optional member call in parentheses",
    'import fs from "node:fs";\nexport const text = (fs?.readFileSync)("a");',
  ],
  [
    "asserted optional member call",
    'import fs from "node:fs";\nexport const text = (fs?.readFileSync)!("a");',
  ],
  [
    "opener called through a second name",
    'import fs from "node:fs";\nconst read = fs.readFileSync;\nconst load = read;\nexport const text = load("a");',
  ],
  [
    "sequence that discards the call position",
    'import fs from "node:fs";\nexport const read = (0, fs.readFileSync);',
  ],
  [
    "opener called through four names",
    'import fs from "node:fs";\nconst a = fs.readFileSync;\nconst b = a;\nconst c = b;\nconst d = c;\nexport const text = d("a");',
  ],
  [
    "call too far from the opener to resolve",
    'const fs = await import("node:fs");\nconst source = fs;\nconst io = source;\nconst { readFileSync } = io;\nconst read = readFileSync;\nconst load = read;\nconst run = load;\nexport const text = run("a");',
  ],
  [
    "names that alias each other",
    'import fs from "node:fs";\nvar a = fs.readFileSync;\nvar b = a;\nvar a = b;\nexport const read = b;',
  ],
  [
    "typeof check on an import that also escapes",
    'import { open } from "node:fs";\nexport const present = typeof open === "function";\nexport const fn = open;',
  ],
  [
    "unused import",
    'import { readFileSync } from "node:fs";\nexport const text = "";',
  ],
  [
    "cast member call",
    'import fs from "node:fs";\nexport const load = (p: string) => (fs.readFileSync as (p: string) => string)(p);',
  ],
];

const admittedCases: readonly (readonly [string, string])[] = [
  [
    "existsSync",
    'import { existsSync } from "node:fs";\nexport const present = (p: string) => existsSync(p);',
  ],
  [
    "lstatSync",
    'import { lstatSync } from "node:fs";\nexport const stat = (p: string) => lstatSync(p);',
  ],
  [
    "statSync",
    'import { statSync } from "node:fs";\nexport const stat = (p: string) => statSync(p);',
  ],
  [
    "node:fs/promises lstat",
    'import { lstat } from "node:fs/promises";\nexport const stat = (p: string) => lstat(p);',
  ],
  [
    "namespace existsSync",
    'import * as fs from "node:fs";\nexport const present = (p: string) => fs.existsSync(p);',
  ],
  [
    "kernel writeRootedFile",
    'import { writeRootedFile } from "agent-cli-kernel/rooted-file";\nexport const save = (root: string, bytes: Uint8Array) => writeRootedFile(root, "a.json", bytes).kind;',
  ],
  [
    "typeof an imported opener",
    'import { open } from "node:fs";\nexport const present = typeof open === "function";',
  ],
  [
    "typeof a destructured opener",
    'import fs from "node:fs";\nconst { open } = fs;\nexport const present = typeof open === "function";',
  ],
  ["type specifier re-export", 'export { type readFileSync } from "node:fs";'],
  ["type-only re-export", 'export type { readFileSync } from "node:fs";'],
  ["type-only star re-export", 'export type * from "node:fs";'],
  ["star re-export of another module", 'export * from "node:path";'],
  ["metadata re-export", 'export { existsSync } from "node:fs";'],
  [
    "metadata member without a call",
    'import fs from "node:fs";\nexport const present = fs.existsSync;',
  ],
  [
    "nested destructured metadata",
    'import fs from "node:fs";\nconst {\n  promises: { lstat },\n} = fs;\nexport const fn = lstat;',
  ],
  [
    "typeof an fs opener",
    'import fs from "node:fs";\nexport const present = typeof fs.readFileSync === "function";',
  ],
  [
    "typeof a Bun opener",
    'export const present = typeof Bun.file === "function";',
  ],
  [
    "same-named member of another object",
    "const files = { readFileSync: 1 };\nexport const size = files.readFileSync;",
  ],
];

test("rooted-file-reads refuses every path-based opener in src/ and scripts/ and names the rooted reader and writer", async () => {
  for (const filePath of sourceAndScriptPaths) {
    for (const [label, code] of refusedCases) {
      const found = await syntaxLintRuleHits(ruleId, filePath, code);
      expect(
        found.map(({ message }) => message.includes(expectedRepair)),
        `${filePath} (${label})`,
      ).toEqual([true]);
    }
  }
});

test("rooted-file-reads refuses aliased, dynamic, default, namespace, and computed bypass spellings", async () => {
  for (const filePath of sourceAndScriptPaths) {
    for (const [label, code] of bypassCases) {
      const found = await syntaxLintRuleHits(ruleId, filePath, code);
      expect(
        found.map(({ message }) => message.includes(expectedRepair)),
        `${filePath} (${label})`,
      ).toEqual([true]);
    }
  }
});

test("rooted-file-reads admits existsSync, lstatSync, statSync, and lstat in src/ and scripts/", async () => {
  for (const filePath of sourceAndScriptPaths) {
    for (const [label, code] of admittedCases) {
      expect(
        await syntaxLintRuleHits(ruleId, filePath, code),
        `${filePath} (${label})`,
      ).toEqual([]);
    }
  }
});

test("rooted-file-reads is on in src/ and scripts/", async () => {
  for (const filePath of sourceAndScriptPaths) {
    expect(await ruleOn(ruleId, filePath), filePath).toBe(true);
    const found = await messages(
      filePath,
      'import { readFileSync } from "node:fs";\nexport const read = (p: string) => readFileSync(p);',
    );
    expect(
      found.filter((entry) => entry.ruleId === ruleId),
      filePath,
    ).toHaveLength(1);
  }
});

test("rooted-file-reads is off in tests/ and in each exempt owner file", async () => {
  for (const filePath of [
    "tests/template/doctor/doctor.test.ts",
    "scripts/test-run.ts",
    "src/template-upgrade/worktree.ts",
    "src/doctor/doctor.ts",
  ]) {
    expect(await ruleOn(ruleId, filePath), filePath).toBe(false);
    const found = await messages(
      filePath,
      'import { readFileSync } from "node:fs";\nexport const read = (p: string) => readFileSync(p);',
    );
    expect(
      found.filter((entry) => entry.ruleId === ruleId),
      filePath,
    ).toEqual([]);
  }
});

test("Bun built-in readers restriction stays active in src/ and scripts/ alongside rooted-file-reads", async () => {
  for (const filePath of sourceAndScriptPaths) {
    const found = await messages(
      filePath,
      'import yaml from "yaml";\nexport const parse = yaml;\n',
    );
    const hit = found.find(
      (entry) => entry.ruleId === "@typescript-eslint/no-restricted-imports",
    );
    expect(hit?.message, filePath).toContain("Bun.YAML, Bun.TOML or Bun.JSONC");
  }
});
