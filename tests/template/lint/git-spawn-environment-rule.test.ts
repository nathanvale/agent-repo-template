import { expect, test } from "bun:test";
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import gitEnvironmentRules from "../../../config/git-environment-rules.mjs";
import { hits } from "../../support/template-lint.ts";

const rule = "git-spawn-environment";
const helperRepair = "scripts/git-environment.ts";
const inheritedMessage = "passes no env, so it inherits";
const unstrippedMessage = "does not come from the stripped environment helper";

const spawnCases = [
  ['Bun.spawnSync(["git", "status"], { cwd: root });', inheritedMessage],
  ['Bun.spawn(["git", "status"]);', inheritedMessage],
  [
    'Bun.spawnSync(["git", "status"], { cwd: root, env: process.env });',
    unstrippedMessage,
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });',
    unstrippedMessage,
  ],
  [
    'const env = { ...process.env };\nBun.spawnSync(["git", "status"], { env });',
    unstrippedMessage,
  ],
  ['Bun.spawnSync(["git", "status"], { env: Bun.env });', unstrippedMessage],
  [
    'Bun.spawnSync(["git", "status"], { env: { ...Bun.env, GIT_TERMINAL_PROMPT: "0" } });',
    unstrippedMessage,
  ],
  [
    'spawnBounded(["git", "status"], { cwd: root, env: process.env });',
    unstrippedMessage,
  ],
  [
    'startChild(["git", "status"], { env: { ...process.env } });',
    unstrippedMessage,
  ],
  [
    'function git(env = process.env) {\n  Bun.spawnSync(["git", "status"], { env: { ...env, GIT_OPTIONAL_LOCKS: "0" } });\n}',
    unstrippedMessage,
  ],
  ['Bun.spawnSync(["git", "status"], { env: undefined });', unstrippedMessage],
  [
    'const env = undefined;\nBun.spawnSync(["git", "status"], { env });',
    unstrippedMessage,
  ],
  ['let env;\nBun.spawnSync(["git", "status"], { env });', unstrippedMessage],
  [
    'const options = { env: process.env };\nBun.spawnSync(["git", "status"], options);',
    unstrippedMessage,
  ],
  [
    'const options = { cwd: root };\nBun.spawnSync(["git", "status"], options);',
    inheritedMessage,
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: { GIT_DIR: process.env.GIT_DIR } });',
    unstrippedMessage,
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: { ...gitEnvironment(process.env), GIT_INDEX_FILE: process.env.GIT_INDEX_FILE } });',
    unstrippedMessage,
  ],
  [
    'const inner = (env) => ({ ...env });\nconst outer = (base) => inner(base);\nBun.spawnSync(["git", "status"], { env: outer(process.env) });',
    unstrippedMessage,
  ],
  [
    'const inner = (env) => ({ ...env });\nconst outer = (base = process.env) => inner(base);\nBun.spawnSync(["git", "status"], { env: outer() });',
    unstrippedMessage,
  ],
  [
    'const inner = (env) => ({ ...env });\nconst outer = (env) => inner(process.env);\nBun.spawnSync(["git", "status"], { env: outer(gitEnvironment(process.env)) });',
    unstrippedMessage,
  ],
  [
    'const outer = (base) => {\n  const inner = () => ({ ...base });\n  return inner();\n};\nBun.spawnSync(["git", "status"], { env: outer(process.env) });',
    unstrippedMessage,
  ],
  [
    'const swap = (first, second) => (ready ? second : swap(second, first));\nBun.spawnSync(["git", "status"], { env: swap(process.env, gitEnvironment(process.env)) });',
    unstrippedMessage,
  ],
  [
    'const locale = (env) => ({ ...env, LC_ALL: "C" });\nconst quiet = (env) => ({ ...locale(env), GIT_PAGER: "cat" });\nconst prompt = (env) => ({ ...quiet(env), GIT_TERMINAL_PROMPT: "0" });\nBun.spawnSync(["git", "status"], { env: prompt(process.env) });',
    unstrippedMessage,
  ],
  [
    'const inner = (env) => {\n  const made = { ...env, A: "1" };\n  return made;\n};\nconst outer = (base) => {\n  const made = { ...base, B: "1" };\n  return inner(made);\n};\nconst env = outer(process.env);\nBun.spawnSync(["git", "status"], { env: env });',
    unstrippedMessage,
  ],
  [
    'const withLocale = (env = process.env) => ({ ...env, LC_ALL: "C" });\nexport function status(env?: NodeJS.ProcessEnv) {\n  Bun.spawnSync(["git", "status"], { env: withLocale(env) });\n}',
    unstrippedMessage,
  ],
  [
    'declare function made(env: unknown): Record<string, string>;\nBun.spawnSync(["git", "status"], { env: made(process.env) });',
    unstrippedMessage,
  ],
  [
    'function made(env: string): object;\nfunction made(env: object): object;\nfunction made(env: unknown) {\n  return { ...env };\n}\nBun.spawnSync(["git", "status"], { env: made(process.env) });',
    unstrippedMessage,
  ],
  [
    'const withLocale = (env = gitEnvironment(process.env)) => ({ ...env, LC_ALL: "C" });\nexport function status(env?: NodeJS.ProcessEnv) {\n  Bun.spawnSync(["git", "status"], { env: withLocale(env) });\n}',
    undefined,
  ],
  [
    'function made(env: string): object;\nfunction made(env: object): object;\nfunction made(env: unknown) {\n  return { ...env };\n}\nBun.spawnSync(["git", "status"], { env: made(gitEnvironment(process.env)) });',
    undefined,
  ],
  [
    'const pick = ({ env }) => env;\nBun.spawnSync(["git", "status"], { env: pick({ env: process.env }) });',
    unstrippedMessage,
  ],
  [
    'const pair = (first, second = first) => ({ ...second });\nBun.spawnSync(["git", "status"], { env: pair(process.env) });',
    unstrippedMessage,
  ],
  [
    'const inner = (env) => ({ ...env });\nconst outer = (base) => inner(base);\nBun.spawnSync(["git", "status"], { env: outer(gitEnvironment(process.env)) });',
    undefined,
  ],
  [
    'const inner = (env) => ({ ...env });\nconst outer = (env) => inner(env);\nBun.spawnSync(["git", "status"], { env: outer(gitEnvironment(process.env)) });',
    undefined,
  ],
  [
    'const inner = (env) => ({ ...env });\nfunction run(base) {\n  Bun.spawnSync(["git", "status"], { env: inner(base) });\n}',
    undefined,
  ],
  [
    'function run(base) {\n  const inner = () => ({ ...base });\n  Bun.spawnSync(["git", "status"], { env: inner() });\n}',
    undefined,
  ],
  [
    'const pair = (first, second = first) => ({ ...second });\nBun.spawnSync(["git", "status"], { env: pair(gitEnvironment(process.env)) });',
    undefined,
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: gitEnvironment(process.env) });',
    undefined,
  ],
  [
    'function git(root, env = stagedEnvironment(root, process.env)) {\n  Bun.spawnSync(["git", "status"], { env: { ...env, GIT_OPTIONAL_LOCKS: "0" } });\n}',
    undefined,
  ],
  [
    'const options = { env: gitEnvironment(process.env) };\nBun.spawnSync(["git", "status"], options);',
    undefined,
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: { ...gitEnvironment(process.env), GIT_INDEX_FILE: index } });',
    undefined,
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: { ...withoutRepositoryLocation(process.env), GIT_TERMINAL_PROMPT: "0" } });',
    undefined,
  ],
  [
    'const clean = gitEnvironment(process.env);\nBun.spawnSync(["git", "status"], { env: clean });',
    undefined,
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: Object.fromEntries(Object.entries(gitEnvironment(process.env)).filter(([name]) => name !== "X")) });',
    undefined,
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: { PATH: process.env.PATH } });',
    undefined,
  ],
  ['spawnBounded(["git", "status"], { cwd: root });', undefined],
  ['Bun.spawnSync(["bun", "x"], { cwd: root });', undefined],
  ['runInFixture(["git", "add"], tree, { GIT_INDEX_FILE: index });', undefined],
  ['function run(env) {\n  Bun.spawnSync(["git"], { env });\n}', undefined],
] as const;

for (const [code, expected] of spawnCases)
  test(`git-spawn-environment ${expected === undefined ? "admits" : "refuses"} ${JSON.stringify(code)}`, async () => {
    const found = await hits(rule, "src/setup/setup.ts", code);
    expect(
      found.map(({ message }) =>
        expected !== undefined &&
        message.includes(expected) &&
        message.includes(helperRepair)
          ? "names the cause and the helper"
          : message,
      ),
    ).toEqual(expected === undefined ? [] : ["names the cause and the helper"]);
  });

test.each([
  "src/setup/setup.ts",
  "scripts/check-names.ts",
  "tests/template/doctor/doctor.test.ts",
])(
  "git-spawn-environment refuses a bare git spawn in %s, and admits the same spawn given the helper's env",
  async (file) => {
    const bare = await hits(rule, file, 'Bun.spawnSync(["git", "status"]);');
    expect(bare.map(({ line }) => line)).toEqual([1]);
    const stripped = await hits(
      rule,
      file,
      'Bun.spawnSync(["git", "status"], { env: gitEnvironment(process.env) });',
    );
    expect(stripped).toEqual([]);
  },
);

function ruleIdsWith(options: readonly unknown[], code: string): string[] {
  return new Linter({ configType: "flat" })
    .verify(
      code,
      [
        {
          files: ["**/*.ts"],
          languageOptions: { parser: tseslint.parser },
          plugins: { repository: gitEnvironmentRules },
          rules: { "repository/git-spawn-environment": ["error", ...options] },
        },
      ],
      "probe.ts",
    )
    .map(({ ruleId }) => ruleId ?? "fatal");
}

test("a repository's own stripping helper passes only once the helpers option names it", () => {
  const code =
    'Bun.spawnSync(["git", "status"], { env: { ...ownStripped(), GIT_TERMINAL_PROMPT: "0" } });';
  expect(ruleIdsWith([], code)).toEqual(["repository/git-spawn-environment"]);
  expect(ruleIdsWith([{ helpers: ["ownStripped"] }], code)).toEqual([]);
});
