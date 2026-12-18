import { expect, test } from "bun:test";
import {
  hits,
  messages,
  ruleOn,
  templateSourceFile,
} from "../../support/template-lint.ts";

const strictTextRepair =
  "Repair: read with readRootedText or decode with decodeStrict from strict-text.ts, and parse JSON with parseStrictJson (bytes) or parseStrictJsonText (text), which drop one leading byte-order mark as .json() does.";
const gitPathListRepair =
  "Repair: list paths with gitPathList from branch-changes.ts.";

const sourceAndScriptPaths = [
  templateSourceFile,
  "scripts/check-file-size.ts",
] as const;

test("no-lossy-text-encoding refuses utf8 decoding calls in src/ and scripts/ and admits writes", async () => {
  const refused = [
    'import { readFileSync } from "node:fs";\nexport const read = (p: string) => readFileSync(p, "utf8");',
    'import { readFileSync } from "node:fs";\nexport const read = (p: string) => readFileSync(p, { encoding: "utf-8" });',
    'export const read = (b: Buffer) => b.toString("utf8");',
  ];
  const admitted = [
    'import { writeFileSync } from "node:fs";\nexport const save = (p: string, s: string) => writeFileSync(p, s, "utf8");',
    'import { decodeStrict } from "./strict-text.ts";\nexport const read = (b: Uint8Array) => decodeStrict(b);',
  ];
  for (const filePath of sourceAndScriptPaths) {
    for (const code of refused) {
      const found = await hits("no-lossy-text-encoding", filePath, code);
      expect(
        found.map(({ message }) => message.includes(strictTextRepair)),
        `${filePath}: ${code}`,
      ).toEqual([true]);
    }
    for (const code of admitted) {
      expect(
        await hits("no-lossy-text-encoding", filePath, code),
        `${filePath}: ${code}`,
      ).toEqual([]);
    }
  }
});

test("decoder-owner refuses new TextDecoder outside strict-text.ts and admits it inside the owner", async () => {
  const code = "export const decoder = new TextDecoder();";
  for (const filePath of sourceAndScriptPaths) {
    const found = await hits("decoder-owner", filePath, code);
    expect(
      found.map(({ message }) => message.includes(strictTextRepair)),
      filePath,
    ).toEqual([true]);
  }
  expect(await hits("decoder-owner", "scripts/strict-text.ts", code)).toEqual(
    [],
  );
});

test("no-whole-body-text refuses Bun.file().text(), Response.json() and Bun.stdin.text() in src/ and scripts/", async () => {
  const refused = [
    "export const read = (p: string) => Bun.file(p).text();",
    "export const read = (p: string) => Bun.file(p).json();",
    "export const read = (r: Response) => r.text();",
    "export const read = (r: Response) => r.json();",
    "export const read = (r: Response | undefined) => r?.text();",
    "export const read = () => Bun.stdin.text();",
  ];
  const admitted = [
    "export const read = (p: string) => Bun.file(p).bytes();",
    "export const read = (custom: { text(): string }) => custom.text();",
  ];
  for (const filePath of sourceAndScriptPaths) {
    for (const code of refused) {
      const found = await hits("no-whole-body-text", filePath, code);
      expect(
        found.map(({ message }) => message.includes(strictTextRepair)),
        `${filePath}: ${code}`,
      ).toEqual([true]);
    }
    for (const code of admitted) {
      expect(
        await hits("no-whole-body-text", filePath, code),
        `${filePath}: ${code}`,
      ).toEqual([]);
    }
  }
});

test("no-lossy-buffer-text refuses no-arg .toString() on Buffer and Uint8Array and admits non-buffers and explicit hex", async () => {
  const refused = [
    "export const read = (b: Buffer) => b.toString();",
    "export const read = (b: Uint8Array) => b.toString();",
    "export const read = (b: Buffer | string) => b.toString();",
    "export const read = <T extends Buffer>(b: T) => b.toString();",
  ];
  const admitted = [
    'export const read = (b: Buffer) => b.toString("hex");',
    "export const read = (n: number) => n.toString();",
  ];
  for (const filePath of sourceAndScriptPaths) {
    for (const code of refused) {
      const found = await hits("no-lossy-buffer-text", filePath, code);
      expect(
        found.map(({ message }) => message.includes(strictTextRepair)),
        `${filePath}: ${code}`,
      ).toEqual([true]);
    }
    for (const code of admitted) {
      expect(
        await hits("no-lossy-buffer-text", filePath, code),
        `${filePath}: ${code}`,
      ).toEqual([]);
    }
  }
});

test("git-path-list-owner refuses ls-files, ls-tree, and --name-only outside branch-changes.ts and admits gitPathList", async () => {
  const refused = [
    'export const a = ["ls-files"];',
    'export const b = ["ls-tree", "HEAD"];',
    'export const c = ["diff", "--name-only"];',
    'export const d = (git: (...args: string[]) => string) => git("ls-files");',
  ];
  for (const filePath of sourceAndScriptPaths) {
    for (const code of refused) {
      const found = await hits("git-path-list-owner", filePath, code);
      expect(
        found.map(({ message }) => message.includes(gitPathListRepair)),
        `${filePath}: ${code}`,
      ).toEqual([true]);
    }
    expect(
      await hits(
        "git-path-list-owner",
        filePath,
        'export const listed = (gitPathList: (fn: () => string, args: string[]) => string[], fn: () => string) => gitPathList(fn, ["ls-files"]);',
      ),
    ).toEqual([]);
  }
  expect(
    await hits(
      "git-path-list-owner",
      "scripts/branch-changes.ts",
      'export const a = ["ls-files"];',
    ),
  ).toEqual([]);
});

test("all five strict decoding rules are off in tests/", async () => {
  const testFile = "tests/template/doctor/doctor.test.ts";
  const ruleNames = [
    "repository/no-lossy-text-encoding",
    "repository/decoder-owner",
    "repository/no-whole-body-text",
    "repository/no-lossy-buffer-text",
    "repository/git-path-list-owner",
  ] as const;
  for (const rule of ruleNames) {
    expect(await ruleOn(rule, testFile), rule).toBe(false);
  }
});

test("src/cli.ts still refuses process.stdout after the strict decoding rules land", async () => {
  const found = await messages(
    "src/cli.ts",
    'process.stdout.write("hi\\n");\n',
  );
  const hit = found.find((entry) => entry.ruleId === "no-restricted-syntax");
  expect(hit?.message).toContain("process.stdout");
});
