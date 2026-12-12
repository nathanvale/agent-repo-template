import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  generatedLint,
  generatedRepositoryOnce,
} from "../../support/generated-lint.ts";
import { processWatchdog } from "../../support/process.ts";

const generated = generatedRepositoryOnce("fixture-process-lint-");
const rules = new Set([
  "repository/process-runner-only",
  "repository/tests-use-bounded-wait",
]);
const file = "tests/support/fixture-process.ts";

const carriedFixture = `export function captureProcess(command: readonly string[], stdin: Uint8Array) {
  const run = Bun.spawnSync([...command], { stdin, timeout: 10_000, maxBuffer: 1_048_576, detached: true });
  process.kill(-run.pid, "SIGKILL");
  return run;
}

export function startProcess(command: readonly string[]) {
  return Bun.spawn([...command], { stdin: "pipe", stdout: "pipe", stderr: "pipe", detached: true });
}

export async function endsWithin(work: Promise<unknown>, milliseconds: number) {
  let bound: ReturnType<typeof setTimeout> | undefined;
  const boundReached = new Promise<false>((resolve) => { bound = setTimeout(() => resolve(false), milliseconds); });
  try {
    return await Promise.race([work.then(() => true as const), boundReached]);
  } finally {
    clearTimeout(bound);
  }
}
`;

const fixtureOnTheProcessRunner = `import { runChildAndWait, startChild } from "../../scripts/process-runner.ts";
import { boundedWait } from "./bounded-wait.ts";

const captureByteLimit = 1_048_576;

export function captureProcess(command: readonly string[], stdin: Uint8Array, limitMilliseconds: number) {
  return runChildAndWait(command, { input: stdin, limitMilliseconds, outputLimitBytes: captureByteLimit });
}

export async function startPausedProcess(command: readonly string[], barrier: string, limitMilliseconds: number) {
  const input = new TransformStream<Uint8Array, Uint8Array>();
  const reached = Promise.withResolvers<void>();
  let stderr = "";
  const child = startChild(command, {
    input: input.readable,
    limitMilliseconds,
    outputLimitBytes: captureByteLimit,
    onOutput: (stream, chunk) => {
      if (stream === "stderr") stderr += new TextDecoder().decode(chunk);
      if (stderr.includes(barrier)) reached.resolve();
    },
  });
  await boundedWait([reached.promise, child.finished.then(() => undefined)], {
    limitMilliseconds,
    what: \`\${barrier} on the fixture's standard error\`,
  });
  return {
    stop: child.stop,
    release: async (text: string) => {
      const writer = input.writable.getWriter();
      await writer.write(new TextEncoder().encode(text));
      await writer.close();
      return await child.finished;
    },
  };
}
`;

test(
  "FP.a in a generated repository, a fixture that spawns detached children itself and races a timer is refused by both rules, and the same fixture on startChild and runChildAndWait passes both",
  async () => {
    const root = await generated();
    const lint = generatedLint(root);
    const verdict = async (text: string) => {
      writeFileSync(join(root, file), text);
      return await lint(file, text, rules);
    };
    expect({
      carried: await verdict(carriedFixture),
      onTheProcessRunner: await verdict(fixtureOnTheProcessRunner),
    }).toEqual({
      carried: [
        { ruleId: "repository/process-runner-only", line: 2 },
        { ruleId: "repository/process-runner-only", line: 8 },
        { ruleId: "repository/tests-use-bounded-wait", line: 15 },
      ],
      onTheProcessRunner: [],
    });
  },
  processWatchdog(5),
);
