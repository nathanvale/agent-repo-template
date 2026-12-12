import { expect, test } from "bun:test";
import { hits } from "../../support/template-lint.ts";

const testFile = "tests/template/doctor/doctor.test.ts";

async function linesOf(rule: string, code: string) {
  return (await hits(rule, testFile, code)).map(({ line }) => line);
}

const exitCodeCases = [
  ["expect(run.exitCode).toBe(0);", "Repair: pass the run's own error text"],
  ["expect(result.code).toBe(1);", "Repair: pass the run's own error text"],
  ['expect(run["exitCode"]).toBe(0);', "Repair: pass the run's own error text"],
  ["expect(run?.exitCode).toBe(0);", "Repair: pass the run's own error text"],
  ["expect(run.exitCode as number).toBe(0);", "with no message"],
  ["expect(run.exitCode, undefined).toBe(0);", "with no message"],
  ['expect(run.exitCode, "failed").toBe(0);', "passes a constant message"],
  ["expect(run.exitCode, `failed`).toBe(0);", "passes a constant message"],
  ["expect(run.exitCode, run.stderr).toBe(0);", undefined],
  ["expect(run.exitCode, String(run.stderr)).toBe(0);", undefined],
  ["expect(run.exitCode, `${run.stderr}`).toBe(0);", undefined],
  ["expect(exitCode).toBe(0);", "with no message"],
  ["const { exitCode } = run;\nexpect(exitCode).toBe(0);", "with no message"],
  ["const { code } = result;\nexpect(code).toBe(1);", "with no message"],
  [
    "const { exitCode: status } = run;\nexpect(status).toBe(0);",
    "with no message",
  ],
  [
    'const { "code": status } = run;\nexpect(status).toBe(0);',
    "with no message",
  ],
  [
    "const { exitCode = 1 } = run;\nexpect(exitCode).toBe(0);",
    "with no message",
  ],
  ["const check = ({ code }) => expect(code).toBe(0);", "with no message"],
  [
    'const { exitCode } = run;\nexpect(exitCode, "failed").toBe(0);',
    "passes a constant message",
  ],
  [
    "const { exitCode, stderr } = run;\nexpect(exitCode, stderr).toBe(0);",
    undefined,
  ],
  ["const code = 1;\nexpect(code).toBe(1);", undefined],
  ["const { status } = run;\nexpect(status).toBe(0);", undefined],
  ["const { code: { value } } = run;\nexpect(value).toBe(0);", undefined],
  ["expect(run.signalCode).toBe(null);", undefined],
  ['expect(exitCodeOf(run, "label")).toBe(1);', "with no message"],
  ["expect(helpers.readExitCode(run)).toBe(0);", "with no message"],
  ['expect(readExitcode(run), "failed").toBe(0);', "passes a constant message"],
  ['expect(exitCodeOf(run, "label"), run.stderr).toBe(1);', undefined],
  ["expect(helpers.readExitCode(run), `${run.stdout}`).toBe(0);", undefined],
  ["expect(readStatus(run)).toBe(0);", undefined],
  [
    "expect({ caller, exitCode }).toEqual({ caller, exitCode: 3 });",
    "with no message",
  ],
  ["expect({ code: run.code }).toEqual({ code: 1 });", "with no message"],
  [
    'expect({ "exitCode": run.exitCode }).toEqual({ exitCode: 0 });',
    "with no message",
  ],
  [
    'expect({ exitCode }, "failed").toEqual({ exitCode: 0 });',
    "passes a constant message",
  ],
  [
    "expect({ exitCode: ran.exitCode, stdout: ran.stdout }).toEqual({ exitCode: 0, stdout: '' });",
    undefined,
  ],
  ["expect({ code, message }).toEqual({ code: 1, message });", undefined],
  [
    "expect({ caller, exitCode }, run.stderr).toEqual({ caller, exitCode: 3 });",
    undefined,
  ],
  ["expect({ status: 1 }).toEqual({ status: 1 });", undefined],
] as const;

for (const [code, fix] of exitCodeCases)
  test(`require-exit-code-message ${fix ? "refuses" : "admits"} ${code}`, async () => {
    const found = await hits("require-exit-code-message", testFile, code);
    expect(
      found.map(({ message }) => fix !== undefined && message.includes(fix)),
    ).toEqual(fix ? [true] : []);
  });

const operators = [
  "===",
  "!==",
  "==",
  "!=",
  "<",
  "<=",
  ">",
  ">=",
  "&&",
  "||",
  "??",
  "instanceof",
  "in",
];
const collapsingMatchers = [
  "toBe(true)",
  "toBe(false)",
  "toEqual(true)",
  "toEqual(false)",
  "toStrictEqual(true)",
  "not.toBe(true)",
  "toBeTrue()",
  "toBeFalse()",
  "toBeTruthy()",
  "toBeFalsy()",
];

test("no-collapsed-boolean-expect refuses every comparison or logical subject with every boolean matcher", async () => {
  const lines = operators.flatMap((operator) =>
    collapsingMatchers.map((matcher) => `expect(a ${operator} b).${matcher};`),
  );
  expect(
    await linesOf("no-collapsed-boolean-expect", lines.join("\n")),
  ).toEqual(lines.map((_, index) => index + 1));
});

test("no-collapsed-boolean-expect admits a side, a whole value or a matcher that prints both sides", async () => {
  const lines = [
    "expect(a).toBe(b);",
    "expect(list).toContain(item);",
    "expect(a === b).toBe(c);",
    "expect(a + b).toBe(3);",
    "expect(!a).toBe(true);",
    "expect(a.includes(b)).toBe(true);",
    'expect(a === b).toEqual("yes");',
  ];
  expect(
    await linesOf("no-collapsed-boolean-expect", lines.join("\n")),
  ).toEqual([]);
});

test("no-collapsed-boolean-expect names the matcher and the repair", async () => {
  const [found] = await hits(
    "no-collapsed-boolean-expect",
    testFile,
    "expect((a && b) as boolean).toBe(true);",
  );
  expect(found?.message).toContain(".toBe(true) collapses both sides");
  expect(found?.message).toContain("Repair: assert each side");
});

const settlers = ["resolves", "rejects"];
const floating = [
  "expect(work).SETTLER.toBe(1);",
  "void expect(work).SETTLER.toBe(1);",
  "const pending = expect(work).SETTLER.toBe(1);",
  "expect(work).SETTLER.not.toBe(1);",
  "Promise.all([expect(work).SETTLER.toBe(1)]);",
  "await Promise.race([expect(work).SETTLER.toBe(1)]);",
  "[1].map(() => { expect(work).SETTLER.toBe(1); });",
];
const settledForms = [
  "await expect(work).SETTLER.toBe(1);",
  "await expect(work).SETTLER.not.toBe(1);",
  "const f = () => expect(work).SETTLER.toBe(1);",
  "const g = () => { return expect(work).SETTLER.toBe(1); };",
  "await Promise.all([expect(work).SETTLER.toBe(1), expect(more).SETTLER.toBe(2)]);",
  "const h = () => Promise.all([expect(work).SETTLER.toBe(1)]);",
  "await (expect(work).SETTLER.toBe(1) as Promise<void>);",
];

test("require-awaited-async-expect refuses every floating resolves or rejects chain", async () => {
  const lines = settlers.flatMap((settler) =>
    floating.map((line) => line.replaceAll("SETTLER", settler)),
  );
  expect(
    await linesOf("require-awaited-async-expect", lines.join("\n")),
  ).toEqual(lines.map((_, index) => index + 1));
});

test("require-awaited-async-expect admits an awaited, returned or Promise.all chain", async () => {
  const lines = settlers.flatMap((settler) =>
    settledForms.map((line) => line.replaceAll("SETTLER", settler)),
  );
  expect(
    await linesOf("require-awaited-async-expect", lines.join("\n")),
  ).toEqual([]);
});

test("require-awaited-async-expect names the repair", async () => {
  const [found] = await hits(
    "require-awaited-async-expect",
    testFile,
    "expect(work).rejects.toThrow();",
  );
  expect(found?.message).toContain(
    "Repair: await it (await expect(work).rejects...)",
  );
});
