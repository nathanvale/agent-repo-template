export const antiSlopGate = [
  {
    ruleId: "anti-slop/no-chained-type-assertions",
    refused: `export const value = Number("1") as unknown as string;
`,
    admitted: `export const value = ["a"] as const;
`,
  },
  {
    ruleId: "anti-slop/no-widen-then-assert",
    refused: `type Shape = { readonly name: string };
const known: Shape = { name: "a" };
const widened: unknown = known;
export const narrowed = widened as Shape;
`,
    admitted: `type Shape = { readonly name: string };
const known: Shape = { name: "a" };
export const same = known;
`,
  },
  {
    ruleId: "anti-slop/no-unknown-type-aliases",
    refused: `export type Opaque = unknown;
`,
    admitted: `export type Name = string;
`,
  },
  {
    ruleId: "anti-slop/no-module-mocking",
    refused: `import { mock } from "bun:test";

void mock.module("./dependency.ts", () => ({}));
`,
    admitted: `import { mock } from "bun:test";

export const spy = mock(() => 1);
`,
  },
  {
    ruleId: "anti-slop/no-reduce-accumulator-copy",
    refused: `export const copied = [1, 2].reduce((all, each) => all.concat([each]), []);
`,
    admitted: `export const total = [1, 2].reduce((sum, each) => sum + each, 0);
`,
  },
  {
    ruleId: "anti-slop/no-accumulating-spread",
    refused: `export const spread = [1, 2].reduce((all, each) => [...all, each], []);
`,
    admitted: `export const merged = [...[1, 2], 3];
`,
  },
] as const;

export const repositoryGate = [
  {
    ruleId: "repository/process-runner-only",
    kind: "source",
    refused: `process.exit(1);
`,
    admitted: `process.exitCode = 1;
`,
  },
  {
    ruleId: "repository/no-comments",
    kind: "source",
    refused: `// Loop over the names.
export const names = 1;
`,
    admitted: `// Platform: Bun drains spawn pipes.
export const names = 1;
`,
  },
  {
    ruleId: "repository/no-host-path-literal",
    kind: "source",
    refused: `export const folder = "/tmp/example";
`,
    admitted: `export const shell = "/bin/sh";
`,
  },
  {
    ruleId: "repository/no-locale-compare",
    kind: "source",
    refused: `export const order = (a: string, b: string) => a.localeCompare(b);
`,
    admitted: `export const order = (a: string, b: string) =>
  a < b ? -1 : a > b ? 1 : 0;
`,
  },
  {
    ruleId: "repository/no-in-operator",
    kind: "source",
    refused: `export const declared = (fields: Readonly<Record<string, unknown>>, key: string) =>
  key in fields;
`,
    admitted: `export const declared = (fields: Readonly<Record<string, unknown>>, key: string) =>
  Object.hasOwn(fields, key);
`,
  },
  {
    ruleId: "repository/no-swallowed-catch",
    kind: "source",
    refused: `export function read(): string[] {
  try {
    return [];
  } catch {
    return [];
  }
}
`,
    admitted: `export function read(): string[] {
  try {
    return [];
  } catch (error) {
    throw new Error("read failed", { cause: error });
  }
}
`,
  },
  {
    ruleId: "repository/require-to-throw-message",
    kind: "test",
    refused: `import { expect } from "bun:test";

expect(() => JSON.parse("{")).toThrow();
`,
    admitted: `import { expect } from "bun:test";

expect(() => JSON.parse("{")).toThrow("JSON Parse error");
`,
  },
  {
    ruleId: "repository/require-exit-code-message",
    kind: "test",
    refused: `import { expect } from "bun:test";

const run = Bun.spawnSync(["true"], { stderr: "pipe" });
expect(run.exitCode).toBe(0);
`,
    admitted: `import { expect } from "bun:test";

const run = Bun.spawnSync(["true"], { stderr: "pipe" });
expect(run.exitCode, run.stderr.toString()).toBe(0);
`,
  },
  {
    ruleId: "repository/no-collapsed-boolean-expect",
    kind: "test",
    refused: `import { expect } from "bun:test";

const found = ["ready"];
expect(found[0] === "ready").toBe(true);
`,
    admitted: `import { expect } from "bun:test";

const found = ["ready"];
expect(found[0]).toBe("ready");
`,
  },
  {
    ruleId: "repository/require-awaited-async-expect",
    kind: "test",
    refused: `import { expect } from "bun:test";

expect(Promise.resolve(1)).resolves.toBe(1);
`,
    admitted: `import { expect } from "bun:test";

await expect(Promise.resolve(1)).resolves.toBe(1);
`,
  },
  {
    ruleId: "repository/tests-use-test-folder",
    kind: "test",
    refused: `import { tmpdir } from "node:os";

export const folder = tmpdir();
`,
    admitted: `declare function testFolder(prefix: string): string;

export const folder = testFolder("example-");
`,
  },
  {
    ruleId: "repository/tests-no-sleep",
    kind: "test",
    refused: `export const settled = Bun.sleep(1);
`,
    admitted: `export const settled = Promise.resolve(1);
`,
  },
  {
    ruleId: "repository/tests-no-only",
    kind: "test",
    refused: `import { test } from "bun:test";

const { only } = test;
export const chosen = only;
`,
    admitted: `import { test } from "bun:test";

export const chosen = test.skip;
`,
  },
  {
    ruleId: "repository/tests-use-bounded-wait",
    kind: "test",
    refused: `export const first = Promise.race([Promise.resolve(1)]);
`,
    admitted: `export const every = Promise.all([Promise.resolve(1)]);
`,
  },
] as const;
