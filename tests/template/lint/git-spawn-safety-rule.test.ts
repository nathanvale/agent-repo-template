import { expect, test } from "bun:test";
import { hits, ruleOn } from "../../support/template-lint.ts";

const rule = "git-spawn-safety";
const unhardened = "does not provably set";
const unbounded = "so a hung git hangs its caller";
const opaque = "are not an object literal this rule can read";
const namedRepair = "Repair: pass env: gitEnvironment(process.env)";

const refused = [
  [
    'Bun.spawnSync(["git", "status"], { env: withoutGitLocation(process.env), timeout: 5_000 });',
    [unhardened],
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: gitEnvironment(process.env) });',
    [unbounded],
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: gitEnvironment(process.env), timeout: undefined });',
    [unbounded],
  ],
  ['Bun.spawn(["git", "status"]);', [unhardened, unbounded]],
  [
    'function run(options: Bun.SpawnOptions.OptionsObject) {\n  return Bun.spawnSync(["git", "status"], options);\n}',
    [opaque],
  ],
  [
    'const options = makeOptions();\nBun.spawnSync(["git", "status"], options);',
    [opaque],
  ],
  [
    'Bun.spawnSync(["git", "status"], { ...shared, timeout: 5_000 });',
    [opaque],
  ],
  [
    'startChild(["git", "status"], { limitMilliseconds: 5_000 });',
    [unhardened],
  ],
  [
    'startChild(["git", "status"], { env: gitEnvironment(process.env) });',
    [unbounded],
  ],
  [
    'startChildSession(["git", "status"], { env: withoutRepositoryLocation(process.env), limitMilliseconds: 5_000 });',
    [unhardened],
  ],
  ['spawnBounded(["git", "status"], { cwd: root });', [unhardened]],
  [
    'Bun.spawnSync(["git", "status"], { env: { ...withoutGitLocation(process.env), GIT_TERMINAL_PROMPT: "0" }, timeout: 5_000 });',
    [unhardened],
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: { ...withoutGitLocation(process.env), GIT_OPTIONAL_LOCKS: "0" }, timeout: 5_000 });',
    [unhardened],
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: flag ? gitEnvironment(process.env) : withoutGitLocation(process.env), timeout: 5_000 });',
    [unhardened],
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: Object.fromEntries(Object.entries(withoutGitLocation(process.env)).filter(([name]) => name !== "X")), timeout: 5_000 });',
    [unhardened],
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: Object.fromEntries(Object.entries(gitEnvironment(process.env)).filter(() => false)), timeout: 5_000 });',
    [unhardened],
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: Object.fromEntries(Object.entries(gitEnvironment(process.env)).filter(([name]) => name !== "X")), timeout: 5_000 });',
    [unhardened],
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: { PATH: process.env.PATH ?? "", GIT_OPTIONAL_LOCKS: "1", GIT_NO_LAZY_FETCH: "0" }, timeout: 5_000 });',
    [unhardened],
  ],
  [
    'Bun.spawnSync(["git", "status"], { env: { ...gitEnvironment(process.env), GIT_OPTIONAL_LOCKS: "1" }, timeout: 5_000 });',
    [unhardened],
  ],
  [
    'runProcess(["git", "status"], root, withoutRepositoryLocation(process.env), 5_000);',
    [unhardened],
  ],
  [
    'runProcess(["git", "status"], root, gitEnvironment(process.env));',
    [unbounded],
  ],
  [
    'runProcess(["git", "status"], root, gitEnvironment(process.env), undefined);',
    [unbounded],
  ],
  [
    'function gateEnv() {\n  return { ...withoutRepositoryLocation(process.env), GIT_TERMINAL_PROMPT: "0" };\n}\nrunProcess(["git", "status"], root, gateEnv(), 5_000);',
    [unhardened],
  ],
  [
    'function gateEnv(raw) {\n  if (raw) return process.env;\n  return gitEnvironment(process.env);\n}\nrunProcess(["git", "status"], root, gateEnv(true), 5_000);',
    [unhardened],
  ],
] as const;

const admitted = [
  'Bun.spawnSync(["git", "status"], { env: gitEnvironment(process.env), timeout: 5_000 });',
  'startChild(["git", "status"], { env: gitEnvironment(process.env), limitMilliseconds: 5_000 });',
  'startChildSession(["git", "status"], { env: gitEnvironment(process.env), limitMilliseconds: 5_000 });',
  'spawnBounded(["git", "status"], { env: gitEnvironment(process.env) });',
  'Bun.spawnSync(["git", "status"], { env: { ...withoutRepositoryLocation(process.env), ...gitHardening }, timeout: 5_000 });',
  'Bun.spawnSync(["git", "status"], { env: { PATH: process.env.PATH ?? "", GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1" }, timeout: 5_000 });',
  'const options = { env: stagedEnvironment(root, process.env), timeout: 5_000 };\nBun.spawnSync(["git", "status"], options);',
  'function git(root, env = stagedEnvironment(root, process.env)) {\n  Bun.spawnSync(["git", "status"], { env: { ...env, GIT_TERMINAL_PROMPT: "0" }, timeout: 5_000 });\n}',
  'Bun.spawnSync(["git", "status"], { env: { PATH: process.env.PATH ?? "", "GIT_OPTIONAL_LOCKS": "0", "GIT_NO_LAZY_FETCH": "1" }, "timeout": 5_000 });',
  'Bun.spawnSync(["git", "status"], { env: Object.fromEntries(Object.entries(gitEnvironment(process.env))), timeout: 5_000 });',
  'Bun.spawnSync(["git", "status"], { env: { ...Object.fromEntries(Object.entries(gitEnvironment(process.env)).filter(([name]) => name !== "X")), ...gitHardening }, timeout: 5_000 });',
  'runProcess(["git", "status"], root, gitEnvironment(process.env), 5_000);',
  'function gateEnv(extra) {\n  const base = gitEnvironment(process.env);\n  return extra === undefined ? base : { ...base, EXTRA: extra };\n}\nrunProcess(["git", "status"], root, gateEnv(), 5_000);',
  'const hardened = () => gitEnvironment(process.env);\nBun.spawnSync(["git", "status"], { env: hardened(), timeout: 5_000 });',
  'Bun.spawnSync(["bun", "x"], { cwd: root });',
  'runProcess(["bun", "x"], root, process.env, 5_000);',
] as const;

const causesOf = (messages: readonly string[]) =>
  messages.map((message) => {
    const cause = [unhardened, unbounded, opaque].find((known) =>
      message.includes(known),
    );
    return cause !== undefined && message.includes(namedRepair)
      ? cause
      : message;
  });

for (const [code, expected] of refused)
  test(`git-spawn-safety refuses ${JSON.stringify(code)}, naming the cause and the repair`, async () => {
    const found = await hits(rule, "src/setup/setup.ts", code);
    expect(causesOf(found.map(({ message }) => message))).toEqual([
      ...expected,
    ]);
  });

for (const code of admitted)
  test(`git-spawn-safety admits ${JSON.stringify(code)}`, async () => {
    expect(await hits(rule, "src/setup/setup.ts", code)).toEqual([]);
  });

test("git-spawn-safety names each missing safety setting", async () => {
  const found = await hits(
    rule,
    "src/setup/setup.ts",
    'Bun.spawnSync(["git", "status"], { env: { ...withoutGitLocation(process.env), GIT_OPTIONAL_LOCKS: "0" }, timeout: 5_000 });',
  );
  expect(found.map(({ message }) => message.split(", so git")[0])).toEqual([
    "This git spawn's env does not provably set GIT_NO_LAZY_FETCH",
  ]);
});

test.each([
  ["src/setup/setup.ts", true],
  ["scripts/check-names.ts", true],
  ["tests/template/doctor/doctor.test.ts", false],
])(
  "git-spawn-safety applies to %s: %p, the files the source review instructions cover",
  async (file, applies) => {
    expect(await ruleOn(`repository/${rule}`, file)).toBe(applies);
  },
);
