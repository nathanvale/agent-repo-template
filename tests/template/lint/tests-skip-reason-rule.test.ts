import { expect, test } from "bun:test";
import { hits } from "../../support/template-lint.ts";

const testFile = "tests/template/doctor/doctor.test.ts";
const header = 'import { describe, test } from "bun:test";\n';
const dotted = (receiver: string, form: string) => `${receiver}.${form}`;

const refusal = (call: string, title: string) =>
  `${call}(${title}) skips without a reason, so the Test run cannot list why it did not run. Repair: end the title with [skip: <reason>], as in ${dotted("test", "skip")}("reads the socket [skip: needs loopback]"); a reason on a skipped describe covers the tests inside it. Then run bun run lint again.`;

type Refused = {
  readonly code: string;
  readonly reasoned: string;
  readonly call: string;
  readonly title: string;
};

const refused: Readonly<Record<string, Refused>> = {
  "a skipped test with no reason": {
    code: `${dotted("test", "skip")}("reads the socket", () => {});`,
    reasoned: `${dotted("test", "skip")}("reads the socket [skip: no loopback]", () => {});`,
    call: dotted("test", "skip"),
    title: '"reads the socket"',
  },
  "a test skipped on a false condition, which does not matter": {
    code: `${dotted("test", "skipIf")}(false)("reads the socket", () => {});`,
    reasoned: `${dotted("test", "skipIf")}(false)("reads the socket [skip: no loopback]", () => {});`,
    call: dotted("test", "skipIf"),
    title: '"reads the socket"',
  },
  "a todo test with no reason": {
    code: `${dotted("test", "todo")}("reads the socket");`,
    reasoned: `${dotted("test", "todo")}("reads the socket [skip: not built]");`,
    call: dotted("test", "todo"),
    title: '"reads the socket"',
  },
  "a skipped describe with no reason": {
    code: `${dotted("describe", "skip")}("socket", () => {});`,
    reasoned: `${dotted("describe", "skip")}("socket [skip: no loopback]", () => {});`,
    call: dotted("describe", "skip"),
    title: '"socket"',
  },
  "a describe skipped on a condition with no reason": {
    code: `${dotted("describe", "skipIf")}(true)("socket", () => {});`,
    reasoned: `${dotted("describe", "skipIf")}(true)("socket [skip: no loopback]", () => {});`,
    call: dotted("describe", "skipIf"),
    title: '"socket"',
  },
  "a reason of only spaces": {
    code: `${dotted("test", "skip")}("reads the socket [skip:  ]", () => {});`,
    reasoned: `${dotted("test", "skip")}("reads the socket [skip: no loopback]", () => {});`,
    call: dotted("test", "skip"),
    title: '"reads the socket [skip:  ]"',
  },
  "a reason that does not end the title": {
    code: `${dotted("test", "skip")}("[skip: no loopback] reads the socket", () => {});`,
    reasoned: `${dotted("test", "skip")}("reads the socket [skip: no loopback]", () => {});`,
    call: dotted("test", "skip"),
    title: '"[skip: no loopback] reads the socket"',
  },
  "an alias of test": {
    code: `const t = test;\n${dotted("t", "skip")}("reads the socket", () => {});`,
    reasoned: `const t = test;\n${dotted("t", "skip")}("reads the socket [skip: no loopback]", () => {});`,
    call: dotted("test", "skip"),
    title: '"reads the socket"',
  },
  "a computed member": {
    code: 'test["skip"]("reads the socket", () => {});',
    reasoned: 'test["skip"]("reads the socket [skip: no loopback]", () => {});',
    call: dotted("test", "skip"),
    title: '"reads the socket"',
  },
  "a renamed import": {
    code: `import { test as check } from "bun:test";\n${dotted("check", "todo")}("reads the socket");`,
    reasoned: `import { test as check } from "bun:test";\n${dotted("check", "todo")}("reads the socket [skip: not built]");`,
    call: dotted("test", "todo"),
    title: '"reads the socket"',
  },
  "a todo test on a condition with no reason": {
    code: `${dotted("test", "todoIf")}(true)("reads the socket");`,
    reasoned: `${dotted("test", "todoIf")}(true)("reads the socket [skip: not built]");`,
    call: dotted("test", "todoIf"),
    title: '"reads the socket"',
  },
  "a skipped it with no reason": {
    code: `import { it } from "bun:test";\n${dotted("it", "skip")}("reads the socket", () => {});`,
    reasoned: `import { it } from "bun:test";\n${dotted("it", "skip")}("reads the socket [skip: no loopback]", () => {});`,
    call: dotted("it", "skip"),
    title: '"reads the socket"',
  },
  "a template literal title with no reason": {
    code: `const port = 1;\n${dotted("test", "skip")}(\`reads port \${port}\`, () => {});`,
    reasoned: `const port = 1;\n${dotted("test", "skip")}(\`reads port \${port} [skip: no loopback]\`, () => {});`,
    call: dotted("test", "skip"),
    title: "`reads port ${port}`",
  },
  "a skipped test inside a describe that is not skipped": {
    code: `describe("socket", () => { ${dotted("test", "skip")}("reads", () => {}); });`,
    reasoned: `describe("socket", () => { ${dotted("test", "skip")}("reads [skip: no loopback]", () => {}); });`,
    call: dotted("test", "skip"),
    title: '"reads"',
  },
  "a skipped test inside a describe that is not skipped, though its title ends with a reason":
    {
      code: `describe("socket [skip: no loopback]", () => { ${dotted("test", "skip")}("reads", () => {}); });`,
      reasoned: `describe("socket [skip: no loopback]", () => { ${dotted("test", "skip")}("reads [skip: no loopback]", () => {}); });`,
      call: dotted("test", "skip"),
      title: '"reads"',
    },
};

const withHeader = (code: string) =>
  code.startsWith("import") ? code : `${header}${code}`;

test.each(Object.entries(refused))(
  "tests-skip-reason refuses %s, naming the call and its title, and passes once the title ends with a reason",
  async (_case, { code, reasoned, call, title }) => {
    const text = withHeader(code);
    expect({
      found: await hits("tests-skip-reason", testFile, text),
      reasoned: await hits("tests-skip-reason", testFile, withHeader(reasoned)),
    }).toEqual({
      found: [{ line: text.split("\n").length, message: refusal(call, title) }],
      reasoned: [],
    });
  },
);

const passing: Readonly<Record<string, string>> = {
  "a skipped describe with a reason, whose inner tests give none": `${dotted("describe", "skipIf")}(true)("socket [skip: needs loopback]", () => {\n  test("reads", () => {});\n  ${dotted("test", "skip")}("waits", () => {});\n});`,
  "a reason on the inner test of a describe that is not skipped": `describe("socket", () => {\n  ${dotted("test", "skip")}("reads [skip: needs loopback]", () => {});\n});`,
  "a template literal title ending with a reason": `const port = 1;\n${dotted("test", "skip")}(\`reads port \${port} [skip: needs loopback]\`, () => {});`,
  "a skip method on an object that is not bun:test's": `const runner = { skip: (title: string) => title };\n${dotted("runner", "skip")}("reads the socket");`,
  "a plain test": 'test("reads the socket", () => {});',
  "a skipped test with no reason inside a skipped describe with a reason": `${dotted("describe", "skip")}("socket [skip: needs loopback]", () => {\n  ${dotted("test", "skip")}("reads", () => {});\n});`,
};

test.each(Object.entries(passing))(
  "tests-skip-reason passes %s",
  async (_case, code) => {
    expect(
      await hits("tests-skip-reason", testFile, `${header}${code}`),
    ).toEqual([]);
  },
);
