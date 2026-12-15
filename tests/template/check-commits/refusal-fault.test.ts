import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const cli = join(ROOT, "src", "cli.ts");
const decided = "Closes #12.\n\n## Decisions in this change\n\nNone.\n";
const limitSource = `export function limit(value: number): number {
  if (value > 9) throw new Error("value must be at most 9.");
  return value;
}
`;
const testRunSource = `export function runTests(files: readonly string[]): void {
  if (files.length === 0) throw new Error("no test file ran.");
}
`;

function recordOf(id: string, testFile: string) {
  return `${JSON.stringify({
    id,
    patch: `tests/planted-faults/patches/${id}.patch`,
    testFile,
    title: id,
    source: `${id} fixture`,
  })}\n`;
}

function patchOf(path: string, removed: string, added: string) {
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -2 +2 @@\n-${removed}\n+${added}\n`;
}

function faultOn(id: string, path: string, removed: string) {
  return {
    [`tests/planted-faults/fault-records/${id}.json`]: recordOf(
      id,
      "tests/limit.test.ts",
    ),
    [`tests/planted-faults/patches/${id}.patch`]: patchOf(path, removed, ""),
  };
}

const repository = testFolder("refusal-fault-");
afterAll(() => rmSync(repository, { recursive: true, force: true }));
initRepository(repository);
const base = commitIn(repository, "chore: base", {
  "tests/limit.test.ts": "export {};\n",
  "src/limit.ts": limitSource,
  "scripts/test-run.ts": testRunSource,
  ...faultOn(
    "limit-guard",
    "src/limit.ts",
    '  if (value > 9) throw new Error("value must be at most 9.");',
  ),
  ...faultOn(
    "test-run-guard",
    "scripts/test-run.ts",
    '  if (files.length === 0) throw new Error("no test file ran.");',
  ),
}).sha;

const freshRefusal = `export function named(name: string): string {
  if (name === "") throw new Error("The name is empty. Repair: pass a name.");
  return name;
}
`;

function branch(name: string, changes: Record<string, string>) {
  git(repository, "checkout", "--quiet", "-B", name, base);
  commitIn(repository, `feat: ${name}`, changes);
}

function check(body: string, prBase = base) {
  const ran = Bun.spawnSync(
    [
      process.execPath,
      cli,
      "commits",
      "message",
      "--from-env",
      "--root",
      repository,
      "--json",
    ],
    {
      cwd: ROOT,
      env: {
        ...inherited(),
        ...gitEnv,
        PR_TITLE: "feat: add a refusal",
        PR_BODY: body,
        PR_BASE: prBase,
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    },
  );
  const parsed: unknown = JSON.parse(ran.stdout.toString());
  const result: unknown = Reflect.get(Object(parsed), "result");
  const failures: unknown = Reflect.get(
    Object(Reflect.get(Object(result), "data")),
    "failures",
  );
  return {
    exitCode: ran.exitCode,
    output: `${ran.stderr.toString()}${ran.stdout.toString()}`,
    message: String(Reflect.get(Object(parsed), "message")),
    causeCode: String(Reflect.get(Object(result), "causeCode")),
    rules: Array.isArray(failures)
      ? failures.map((failure: unknown) =>
          String(Reflect.get(Object(failure), "rule")),
        )
      : [],
  };
}

function expectPasses(body: string) {
  const ran = check(body);
  expect(ran.exitCode, ran.output).toBe(0);
  expect(ran.causeCode).toBe("SUCCESS_UNCHANGED");
}

describe("commits message --from-env with PR_BASE refuses a new refusal with no planted fault", () => {
  test("refuses a new Repair refusal whose file no planted fault patches, naming its file and line", () => {
    branch("unfaulted", { "src/named.ts": freshRefusal });
    const ran = check(decided);
    expect(ran.exitCode, ran.output).toBe(3);
    expect(ran.causeCode).toBe("DOMAIN_COMMITS_MESSAGE_RED");
    expect(ran.rules).toEqual(["refusal-fault"]);
    expect(ran.message).toContain("src/named.ts:2");
    expect(ran.message).toContain("Repair:");
    expect(ran.message).toContain("bun src/cli.ts planted-fault add");
    expect(ran.message).toContain("`no-fault: src/named.ts: <reason>`");
  });

  test("passes a new refusal when a planted fault in the branch patches its file", () => {
    branch("faulted", {
      "src/named.ts": freshRefusal,
      ...faultOn(
        "named-guard",
        "src/named.ts",
        '  if (name === "") throw new Error("The name is empty. Repair: pass a name.");',
      ),
    });
    expectPasses(decided);
  });

  test("passes a new refusal in a file an existing planted fault already patches", () => {
    branch("existing", {
      "src/limit.ts": limitSource.replace(
        "  return value;",
        '  if (value < 0) throw new Error("value is negative. Repair: pass 0 or more.");\n  return value;',
      ),
    });
    expectPasses(decided);
  });

  test("passes a refusal in an overlay copy whose source file a planted fault patches", () => {
    branch("overlay", {
      "generated-repository/overlay/packages/test-support/src/test-run.ts": `${testRunSource}export const hint = "Repair: name a test file.";\n`,
    });
    expectPasses(decided);
  });

  test("passes an identifier or key that holds Repair outside a string", () => {
    branch("identifier", {
      "src/fix.ts":
        "export type Fix = { fixRepair: string };\nexport const fix: Fix = { fixRepair: `done` };\nexport const steps = { Repair: fix };\n",
    });
    expectPasses(decided);
  });

  test("passes an unfaulted refusal whose file a filled no-fault line names", () => {
    branch("escaped", { "src/named.ts": freshRefusal });
    expectPasses(
      `${decided}\nno-fault: src/named.ts: the guard is a usage message a test already pins.\n`,
    );
  });

  test("refuses a no-fault line whose reason is unfilled, and keeps the refusal it would excuse", () => {
    branch("unfilled", { "src/named.ts": freshRefusal });
    for (const line of [
      "no-fault: src/named.ts: <reason>",
      "no-fault: src/named.ts:",
      "no-fault: <file>: <reason>",
    ]) {
      const ran = check(`${decided}\n${line}\n`);
      expect(ran.exitCode, ran.output).toBe(3);
      expect(ran.rules, line).toEqual(["no-fault-line", "refusal-fault"]);
      expect(ran.message).toContain("no-fault: <file>: <reason>");
    }
  });

  test("loading the commits and planted faults commands loads no TypeScript compiler", () => {
    const probe = Bun.spawnSync(
      [
        process.execPath,
        "-e",
        `await import(${JSON.stringify(join(ROOT, "src/commits/command.ts"))}); await import(${JSON.stringify(join(ROOT, "src/planted-faults/command.ts"))}); console.log(JSON.stringify(Object.keys(require.cache).filter((path) => path.includes("/node_modules/typescript/"))));`,
      ],
      { cwd: ROOT, stdout: "pipe", stderr: "pipe", timeout: 30_000 },
    );
    expect(probe.exitCode, probe.stderr.toString()).toBe(0);
    expect(JSON.parse(probe.stdout.toString())).toEqual([]);
  });

  test("refuses with the git cause when PR_BASE names no commit", () => {
    branch("missing-base", { "src/named.ts": freshRefusal });
    const ran = check(decided, "no-such-base");
    expect(ran.exitCode, ran.output).toBe(3);
    expect(ran.causeCode).toBe("DOMAIN_COMMITS_GIT_FAILED");
    expect(ran.message).toContain("no-such-base");
    expect(ran.message).toContain("Repair:");
  });
});
