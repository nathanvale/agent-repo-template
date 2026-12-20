import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { ProgramRequest, ProgramsCapability } from "agent-cli-kernel";
import {
  boundedMessage,
  failureWords,
  hasReadableLog,
  missingMessage,
  runTurboTasks,
  totalsOf,
} from "../../../src/turbo/turbo.ts";
import { testFolder } from "../../support/test-folder.ts";
import { parsedPath } from "../../support/parsed-path.ts";

const thirtyMinutes = 30 * 60 * 1_000;
const sixteenMegabytes = 16 * 1_048_576;
const fiveSeconds = 5_000;

function turboBinary(root: string): string {
  return join(root, "node_modules", ".bin", "turbo");
}

function recordingPrograms(requests: ProgramRequest[]): ProgramsCapability {
  const refuse = () => Promise.reject(new Error("not used by tasks run"));
  return {
    inspect: (request) => {
      requests.push(request);
      return Promise.resolve({
        kind: "ran",
        stdout: "",
        stderr: "",
        exitCode: 0,
        terminationConfirmed: true,
        outputTruncated: false,
      });
    },
    supplied: refuse,
    domain: () => {
      throw new Error("not used by tasks run");
    },
  };
}

test("turbo runs for at most 30 minutes and 16 MB of output, with the quiet flags and a PATH the package runner did not extend", async () => {
  const root = testFolder("turbo-run-");
  try {
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
    writeFileSync(turboBinary(root), "");
    const requests: ProgramRequest[] = [];
    const ran = await runTurboTasks(
      recordingPrograms(requests),
      parsedPath,
      root,
      ["test"],
    );
    expect(ran.kind).toBe("passed");
    const [request] = requests;
    expect({
      count: requests.length,
      timeout: request?.timeoutMilliseconds,
      limit: request?.outputLimitBytes,
      shutdown: request?.shutdownMilliseconds,
    }).toEqual({
      count: 1,
      timeout: thirtyMinutes,
      limit: sixteenMegabytes,
      shutdown: fiveSeconds,
    });
    expect(request?.args).toEqual([
      expect.stringMatching(/^PATH=/),
      turboBinary(root),
      "run",
      "test",
      "--output-logs=errors-only",
      "--summarize",
      `--cwd=${root}`,
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a turbo that cannot start is a failed run naming its cause", async () => {
  const root = testFolder("turbo-run-");
  try {
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
    writeFileSync(turboBinary(root), "");
    const programs: ProgramsCapability = {
      ...recordingPrograms([]),
      inspect: () =>
        Promise.resolve({
          kind: "not-started",
          program: "env",
          code: "ENOENT",
          message: "env was not found",
        }),
    };
    const ran = await runTurboTasks(programs, parsedPath, root, ["test"]);
    expect(ran).toMatchObject({
      kind: "failed",
      note: "turbo could not run: env could not start (ENOENT): env was not found",
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a missing turbo binary is reported without running anything", async () => {
  const root = testFolder("turbo-run-");
  try {
    const requests: ProgramRequest[] = [];
    const ran = await runTurboTasks(
      recordingPrograms(requests),
      parsedPath,
      root,
      ["test"],
    );
    expect({ kind: ran.kind, requests: requests.length }).toEqual({
      kind: "missing",
      requests: 0,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failed turbo run names each failed task from its run summary, and marks a log file that is missing", async () => {
  const root = testFolder("turbo-run-");
  try {
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
    writeFileSync(turboBinary(root), "");
    mkdirSync(join(root, ".turbo", "runs"), { recursive: true });
    writeFileSync(
      join(root, ".turbo", "runs", "run.json"),
      JSON.stringify({
        tasks: [
          {
            task: "test",
            package: "cli",
            logFile: "packages/cli/.turbo/turbo-test.log",
            execution: { exitCode: 1 },
          },
          { task: "lint", package: "cli", execution: { exitCode: 0 } },
        ],
      }),
    );
    const programs: ProgramsCapability = {
      ...recordingPrograms([]),
      inspect: () =>
        Promise.resolve({
          kind: "ran",
          stdout: "Summary: .turbo/runs/run.json\n",
          stderr: "",
          exitCode: 1,
          terminationConfirmed: true,
          outputTruncated: false,
        }),
    };
    const ran = await runTurboTasks(programs, parsedPath, root, ["test"]);
    expect(ran).toEqual({
      kind: "failed",
      output: "Summary: .turbo/runs/run.json\n\n",
      failed: [
        {
          packageName: "cli",
          task: "test",
          logFile: join(root, "packages/cli/.turbo/turbo-test.log"),
          logMissing: true,
        },
      ],
      note: null,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a failed run with the package runner's bin folder first on PATH drops that folder and reads as one bounded line naming each task and the totals", async () => {
  const root = testFolder("turbo-run-");
  const pathBefore = process.env.PATH;
  try {
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true });
    writeFileSync(turboBinary(root), "");
    mkdirSync(join(root, ".turbo", "runs"), { recursive: true });
    writeFileSync(
      join(root, ".turbo", "runs", "run.json"),
      JSON.stringify({
        tasks: [{ task: "test", logFile: "", execution: { exitCode: 2 } }],
      }),
    );
    process.env.PATH = `${join(root, "node_modules", ".bin")}${delimiter}/usr/bin`;
    const requests: ProgramRequest[] = [];
    const programs: ProgramsCapability = {
      ...recordingPrograms(requests),
      inspect: (request) => {
        requests.push(request);
        return Promise.resolve({
          kind: "ran",
          stdout:
            "Summary: .turbo/runs/run.json\n Tasks:    0 successful, 1 total\n",
          stderr: "",
          exitCode: 1,
          terminationConfirmed: true,
          outputTruncated: false,
        });
      },
    };
    const ran = await runTurboTasks(programs, parsedPath, root, ["test"]);
    expect(requests[0]?.args[0]).toBe("PATH=/usr/bin");
    expect(ran.kind).toBe("failed");
    const failed = ran.kind === "failed" ? ran.failed : [];
    expect(failed.map(hasReadableLog)).toEqual([false]);
    expect({
      words: failureWords(failed, null),
      totals: totalsOf(ran.kind === "missing" ? "" : ran.output),
      missing: missingMessage("turbo run test", "no turbo", "install it"),
      bounded: boundedMessage(
        "turbo run failed",
        "  Tasks:\n  1  ",
        "rerun it",
      ),
    }).toEqual({
      words: "//#test (log: none)",
      totals: "Tasks: 0 successful, 1 total",
      missing: "Cannot run turbo run test: no turbo. Repair: install it",
      bounded: "turbo run failed. Output: Tasks: 1. Repair: rerun it",
    });
  } finally {
    process.env.PATH = pathBefore;
    rmSync(root, { recursive: true, force: true });
  }
});
