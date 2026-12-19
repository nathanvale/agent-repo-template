import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import {
  bundleEntry,
  bundleOutput,
  bundleRepository,
  runScript,
} from "../../support/bundles-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();
const promptly = 10_000;

// Platform: mkfifo is a POSIX tool; on a platform without it (Windows) these tests skip.
const withoutMkfifo = Bun.which("mkfifo") === null;

async function writerlessFifo(path: string): Promise<void> {
  const made = await spawnBounded(["mkfifo", path]);
  expect(made.exit, made.stderr).toBe(0);
}

async function stillWaiting(
  run: Promise<{ stdout: string; stderr: string; exit: number }>,
): Promise<{ stdout: string; stderr: string; exit: number }> {
  try {
    return await run;
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError")
      return { exit: -1, stdout: "", stderr: "still waiting on the FIFO" };
    throw error;
  }
}

function readInChild(source: string, fifo: string) {
  return stillWaiting(
    spawnBounded([process.execPath, "-e", source], {
      env: { ...process.env, READ_PATH: fifo },
      boundMilliseconds: promptly,
      processGroup: true,
    }),
  );
}

describe.skipIf(withoutMkfifo)(
  "a writerless FIFO is refused, never waited on [skip: mkfifo is missing]",
  () => {
    test(
      "readBoundedUtf8 returns not a regular file for a FIFO with no writer",
      async () => {
        const fifo = join(folder("bounded-fifo-"), "workflow.yml");
        await writerlessFifo(fifo);
        const reader = join(
          ROOT,
          "generated-repository/scripts/toolchain-files.ts",
        );
        const run = await readInChild(
          `const { readBoundedUtf8 } = await import(${JSON.stringify(reader)}); console.log(JSON.stringify(readBoundedUtf8(process.env.READ_PATH, 64)));`,
          fifo,
        );
        expect(run.exit, run.stderr).toBe(0);
        expect(JSON.parse(run.stdout)).toEqual({
          kind: "unreadable",
          reason: "not a regular file",
        });
      },
      processWatchdog(2),
    );

    test(
      "readOptionalFile returns not a regular file for a FIFO with no writer at mise.toml",
      async () => {
        const fifo = join(folder("optional-fifo-"), "mise.toml");
        await writerlessFifo(fifo);
        const reader = join(
          ROOT,
          "generated-repository/scripts/toolchain-files.ts",
        );
        const run = await readInChild(
          `const { readOptionalFile } = await import(${JSON.stringify(reader)}); console.log(JSON.stringify(readOptionalFile(process.env.READ_PATH)));`,
          fifo,
        );
        expect(run.exit, run.stderr).toBe(0);
        expect(JSON.parse(run.stdout)).toEqual({
          kind: "unreadable",
          reason: "not a regular file",
        });
      },
      processWatchdog(2),
    );

    test(
      "readRootFile refuses a FIFO with no writer as not a regular file, with its Repair",
      async () => {
        const root = folder("root-file-fifo-");
        await writerlessFifo(join(root, "settings.json"));
        const reader = join(ROOT, "generated-repository/scripts/root-file.ts");
        const run = await readInChild(
          `const { readRootFile } = await import(${JSON.stringify(reader)}); try { readRootFile(${JSON.stringify(root)}, "settings.json", "bun run check"); console.log("read"); } catch (error) { console.log(error.message); }`,
          join(root, "settings.json"),
        );
        expect(run.exit, run.stderr).toBe(0);
        expect(run.stdout).toBe(
          "settings.json is not a regular file. Repair: replace settings.json with a regular file, then run bun run check again.\n",
        );
      },
      processWatchdog(2),
    );

    test(
      "build:bundles refuses a FIFO with no writer at the bundle output as not a regular file",
      async () => {
        const root = bundleRepository(join(folder("bundles-fifo-"), "repo"), {
          bundles: { [bundleOutput]: bundleEntry },
        });
        mkdirSync(join(root, "tools/greeting/dist"), { recursive: true });
        await writerlessFifo(join(root, bundleOutput));
        const run = await stillWaiting(runScript(root, "build:bundles"));
        expect(run.exit, run.stderr).toBe(2);
        expect(run.stderr).toContain(
          `${bundleOutput} is not a regular file. Repair: remove it, then run bun run build:bundles.`,
        );
      },
      processWatchdog(2),
    );
  },
);
