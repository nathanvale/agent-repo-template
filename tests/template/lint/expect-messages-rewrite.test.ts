import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { planExpectMessages } from "../../../generated-repository/scripts/rewrites/expect-messages.ts";
import { testFolder } from "../../support/test-folder.ts";

const script = resolve(
  import.meta.dir,
  "../../../generated-repository/scripts/rewrites/expect-messages.ts",
);
const typeCheckedPropertyBound = 15_000;
const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true });
});

const compilerOptions = {
  strict: true,
  types: [],
  lib: ["ESNext", "DOM"],
  target: "ESNext",
  module: "Preserve",
  moduleResolution: "bundler",
  noEmit: true,
};
const declarations = [
  "interface Buffer extends Uint8Array { toString(encoding?: string): string }",
  "declare function expect(value: unknown, message?: string): { toBe(expected: unknown): void };",
  "declare const textRun: { exitCode: number; stderr: string };",
  "declare const bothRun: { exitCode: number; stdout: string; stderr: string };",
  "declare const bothBytes: { exitCode: number | null; stdout: Buffer; stderr: Buffer };",
  "declare const bothOptional: { exitCode: number; stdout: string; stderr: string } | undefined;",
  "declare const outStream: { exitCode: number; stdout: ReadableStream<Uint8Array>; stderr: string };",
  "declare const byteRun: { exitCode: number | null; stderr: Buffer };",
  "declare const maybeBytes: { exitCode: number; stderr?: Buffer };",
  "declare const optionalRun: { exitCode: number; stderr: string } | undefined;",
  "declare const streamRun: { exitCode: number; stderr: ReadableStream<Uint8Array> };",
  "declare const rawRun: { exitCode: number; stderr: Uint8Array };",
  "declare const failure: { code: string; message: string };",
  "declare const quiet: { exitCode: number };",
  "declare const runs: { first: { exitCode: number; stderr: string } };",
  "declare function spawnRun(): { exitCode: number; stderr: string };",
];

function fixture(lines: readonly string[]) {
  const root = testFolder("expect-messages-");
  folders.push(root);
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions, include: ["tests/**/*.ts"] }),
  );
  const file = join(root, "tests", "run.test.ts");
  mkdirSync(join(root, "tests"));
  writeFileSync(file, [...declarations, ...lines].join("\n") + "\n");
  return { root, file, first: declarations.length + 1 };
}

const rewrites = [
  [
    "expect(textRun.exitCode).toBe(0);",
    "expect(textRun.exitCode, textRun.stderr).toBe(0);",
  ],
  [
    "expect(byteRun.exitCode).toBe(0);",
    "expect(byteRun.exitCode, byteRun.stderr.toString()).toBe(0);",
  ],
  [
    "expect(maybeBytes.exitCode).toBe(0);",
    "expect(maybeBytes.exitCode, maybeBytes.stderr?.toString()).toBe(0);",
  ],
  [
    "expect(optionalRun?.exitCode).toBe(0);",
    "expect(optionalRun?.exitCode, optionalRun?.stderr).toBe(0);",
  ],
  [
    'expect(failure.code).toBe("ENOENT");',
    'expect(failure.code, failure.message).toBe("ENOENT");',
  ],
  [
    "expect(runs.first.exitCode).toBe(0);",
    "expect(runs.first.exitCode, runs.first.stderr).toBe(0);",
  ],
  [
    'expect(textRun["exitCode"]).toBe(0);',
    'expect(textRun["exitCode"], textRun.stderr).toBe(0);',
  ],
  [
    "expect(textRun.exitCode as number).toBe(0);",
    "expect(textRun.exitCode as number, textRun.stderr).toBe(0);",
  ],
  [
    "expect(\n  textRun.exitCode,\n).toBe(0);",
    "expect(\n  textRun.exitCode, textRun.stderr,\n).toBe(0);",
  ],
  [
    "expect(bothRun.exitCode).toBe(0);",
    "expect(bothRun.exitCode, `${bothRun.stderr}${bothRun.stdout}`).toBe(0);",
  ],
  [
    "expect(bothBytes.exitCode).toBe(0);",
    "expect(bothBytes.exitCode, `${bothBytes.stderr.toString()}${bothBytes.stdout.toString()}`).toBe(0);",
  ],
  [
    "expect(bothOptional?.exitCode).toBe(0);",
    "expect(bothOptional?.exitCode, `${bothOptional?.stderr}${bothOptional?.stdout}`).toBe(0);",
  ],
  [
    "expect(outStream.exitCode).toBe(0);",
    "expect(outStream.exitCode, outStream.stderr).toBe(0);",
  ],
  [
    "expect(bothRun.exitCode, bothRun.stderr).toBe(0);",
    "expect(bothRun.exitCode, `${bothRun.stderr}${bothRun.stdout}`).toBe(0);",
  ],
  [
    "expect(bothRun.exitCode, bothRun.stdout).toBe(0);",
    "expect(bothRun.exitCode, `${bothRun.stderr}${bothRun.stdout}`).toBe(0);",
  ],
  [
    "expect(bothBytes.exitCode, bothBytes.stderr.toString()).toBe(0);",
    "expect(bothBytes.exitCode, `${bothBytes.stderr.toString()}${bothBytes.stdout.toString()}`).toBe(0);",
  ],
] as const;

const leftovers = [
  [
    "expect(streamRun.exitCode).toBe(0);",
    "stderr is ReadableStream<Uint8Array<ArrayBufferLike>>, not text",
  ],
  [
    "expect(rawRun.exitCode).toBe(0);",
    "stderr is Uint8Array<ArrayBufferLike>, not text",
  ],
  [
    "expect(quiet.exitCode).toBe(0);",
    "{ exitCode: number; } has no stderr or message text",
  ],
  [
    "expect(spawnRun().exitCode).toBe(0);",
    "spawnRun() is not a plain name, so naming it twice would run it twice",
  ],
  ['expect(textRun.exitCode, "failed").toBe(0);', "the message is a constant"],
  [
    "expect((\n  spawnRun()\n).exitCode).toBe(0);",
    "( spawnRun() ) is not a plain name, so naming it twice would run it twice",
  ],
] as const;

const untouched = [
  "expect(textRun.exitCode, textRun.stderr).toBe(0);",
  "expect(bothRun.exitCode, `${bothRun.stderr}${bothRun.stdout}`).toBe(0);",
  "expect(bothRun.exitCode, String(bothRun.stderr)).toBe(0);",
  "expect(bothRun.exitCode, textRun.stderr).toBe(0);",
  "expect(textRun.stderr).toBe(0);",
  "expect(exitCode).toBe(0);",
];

test("the expect message rewrite adds the run's own error text where the types prove it, and lists the rest", () => {
  const lines = [
    ...rewrites.map(([before]) => before),
    ...leftovers.map(([before]) => before),
    ...untouched,
  ];
  const { root, file, first } = fixture(lines);
  const plan = planExpectMessages(root, ["tests"]);
  const leftoverStart =
    first +
    rewrites.reduce((sum, [before]) => sum + before.split("\n").length, 0);
  expect(plan.leftovers).toEqual(
    leftovers.map(([, reason], index) => ({
      file: "tests/run.test.ts",
      line: leftoverStart + index,
      reason,
    })),
  );
  expect(plan.rewritten).toHaveLength(rewrites.length);
  expect(plan.texts.get(file)).toBe(
    [
      ...declarations,
      ...rewrites.map(([, after]) => after),
      ...leftovers.map(([before]) => before),
      ...untouched,
    ].join("\n") + "\n",
  );
});

const subjects = ["probe", "probes.first", "probes[0]", "probe!"];
const fields = ["exitCode", "code"];
const stderrTypes = [
  "string",
  "Buffer",
  "string | undefined",
  "Buffer | undefined",
];
const stdoutFields = ["", " stdout: string;", " stdout: Buffer | undefined;"];
const shapes = fields.flatMap((field) =>
  stdoutFields.map((stdout, index) => ({
    field,
    stdout,
    name: `${field}${index}`,
  })),
);
const both = /^`\$\{(.+)\}\$\{(.+)\}`$/;

function probeLines(stderr: string, tag = "") {
  return shapes.flatMap(({ field, stdout, name: base }) => {
    const name = `${base}${tag}`;
    const shape = `{ ${field}: number;${stdout} stderr: ${stderr} }`;
    return [
      `declare const ${name}: ${shape};`,
      `declare const ${name}s: { first: ${shape} } & Record<number, ${shape}>;`,
      ...subjects.map(
        (subject) =>
          `expect(${subject.replace("probe", name)}.${field}).toBe(0);`,
      ),
    ];
  });
}

test(
  "property: every rewrite only inserts a message, and a second pass changes nothing",
  () => {
    for (const stderr of stderrTypes) {
      const { root, file } = fixture(probeLines(stderr));
      const original = readFileSync(file, "utf8");
      const plan = planExpectMessages(root, ["tests"]);
      const rewritten = plan.texts.get(file) ?? original;
      expect(plan.leftovers).toEqual([]);
      expect(plan.rewritten).toHaveLength(shapes.length * subjects.length);
      let restored = rewritten;
      for (const { message } of plan.rewritten)
        restored = restored.replace(`, ${message})`, ")");
      expect(restored).toBe(original);
      writeFileSync(file, rewritten);
      const again = planExpectMessages(root, ["tests"]);
      expect(again.rewritten).toEqual([]);
      expect(again.texts.size).toBe(0);
    }
  },
  typeCheckedPropertyBound,
);

test("property: a message that reads one stream of a run with both upgrades to the both-streams form", () => {
  const { root, file } = fixture(
    stderrTypes.flatMap((stderr, index) => probeLines(stderr, `s${index}`)),
  );
  const target = planExpectMessages(root, ["tests"]).texts.get(file) ?? "";
  for (const side of [1, 2]) {
    const single = target.replace(
      /, (`\$\{.+?\}\$\{.+?\}`)\)/g,
      (_, message: string) => `, ${message.match(both)?.[side] ?? ""})`,
    );
    expect(single).not.toBe(target);
    writeFileSync(file, single);
    expect(planExpectMessages(root, ["tests"]).texts.get(file)).toBe(target);
  }
});

test("bun scripts/rewrites/expect-messages.ts writes the rewrite, prints each leftover as file:line reason and exits 1 while any is left", () => {
  const { root, file, first } = fixture([
    "expect(textRun.exitCode).toBe(0);",
    "expect(quiet.exitCode).toBe(0);",
  ]);
  const ran = Bun.spawnSync([process.execPath, script, "tests"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(ran.exitCode, `${ran.stderr.toString()}${ran.stdout.toString()}`).toBe(
    1,
  );
  expect(ran.stdout.toString()).toBe(
    `tests/run.test.ts:${first + 1} { exitCode: number; } has no stderr or message text\n`,
  );
  expect(ran.stderr.toString()).toBe(
    "Rewrote 1 expect in 1 file; 1 left for a person to fix. Repair: add a diagnostic second argument to each listed expect() call, then run bun run lint:expect-messages again.\n",
  );
  expect(readFileSync(file, "utf8")).toContain(
    "expect(textRun.exitCode, textRun.stderr).toBe(0);",
  );
});

test("the expect message rewrite refuses a path that does not exist and names the repair", () => {
  const { root } = fixture([]);
  const ran = Bun.spawnSync([process.execPath, script, "missing"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(ran.exitCode, `${ran.stderr.toString()}${ran.stdout.toString()}`).toBe(
    2,
  );
  expect(ran.stderr.toString()).toBe(
    "lint:expect-messages: missing does not exist. Repair: pass a file or folder inside this repository, such as tests. (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/lint-expect-messages.md)\n",
  );
});
