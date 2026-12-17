import { expect, test } from "bun:test";
import {
  hits,
  messages,
  ruleOn,
  templateSourceFile,
} from "../../support/template-lint.ts";

const MESSAGE_FRAGMENT = "This catch turns a failure into an ordinary value.";

const refusedBareCatches = [
  "export function run() { try { return work(); } catch { return []; } }",
  "export function run() { try { return work(); } catch { log(); return []; } }",
  "export function run() { try { work(); } catch {} }",
  "export function run(list: string[]) { for (const x of list) { try { work(x); } catch { continue; } } }",
  "export function run() {\n  try {\n    return work();\n  } catch {\n    return ([]);\n  }\n}",
  'export function run() { try { work(); } catch { return () => { throw new Error("x"); }; } }',
] as const;

const refusedPromiseCatches = [
  "export const run = () => work().catch(() => {});",
  "export const run = () => work().catch(() => undefined);",
  "export const run = () => work().catch(function () {});",
] as const;

const admittedShapes = [
  'export function run() { try { work(); } catch { throw new Error("x"); } }',
  'export function run() { try { return work(); } catch (error) { if (error instanceof Error && error.message === "ENOENT") return []; throw error; } }',
  'export function run() { try { work(); } catch (error) { throw new Error("x", { cause: error }); } }',
  "export const run = () => work().catch((error) => { throw error; });",
] as const;

test("no-swallowed-catch refuses bare catches without throw in src/ and scripts/", async () => {
  for (const filePath of [templateSourceFile, "scripts/check-file-size.ts"]) {
    for (const code of refusedBareCatches) {
      const found = await hits("no-swallowed-catch", filePath, code);
      expect(
        found.map(({ message }) => message.includes(MESSAGE_FRAGMENT)),
        `${filePath}: ${code}`,
      ).toEqual([true]);
    }
  }
});

test("no-swallowed-catch refuses zero-parameter promise .catch() callbacks in src/ and scripts/", async () => {
  for (const filePath of [templateSourceFile, "scripts/check-file-size.ts"]) {
    for (const code of refusedPromiseCatches) {
      const found = await hits("no-swallowed-catch", filePath, code);
      expect(
        found.map(({ message }) => message.includes(MESSAGE_FRAGMENT)),
        `${filePath}: ${code}`,
      ).toEqual([true]);
    }
  }
});

test("no-swallowed-catch admits throwing bare catches, inspecting catches, and bound promise catches", async () => {
  for (const filePath of [templateSourceFile, "scripts/check-file-size.ts"]) {
    for (const code of admittedShapes) {
      const found = await hits("no-swallowed-catch", filePath, code);
      expect(found, `${filePath}: ${code}`).toEqual([]);
    }
  }
});

test("no-swallowed-catch is off in tests/", async () => {
  const testFile = "tests/template/doctor/doctor.test.ts";
  expect(await ruleOn("repository/no-swallowed-catch", testFile)).toBe(false);
  const found = await messages(
    testFile,
    [...refusedBareCatches, ...refusedPromiseCatches].join("\n"),
  );
  expect(
    found.filter(({ ruleId }) => ruleId === "repository/no-swallowed-catch"),
  ).toEqual([]);
});
