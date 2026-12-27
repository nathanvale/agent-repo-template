import { afterAll } from "bun:test";
import { realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stopLiveGroups } from "./process-runner.ts";
import { refusalDocsUrl, refusalLine } from "./refusal-entry.ts";
import { holdTestOutput } from "./quiet-passing-tests.ts";
import {
  faultResultStoreVariable,
  insideFolder,
  stopProcess,
  teardownMark,
  testRunFolderVariable,
  testRunProcessVariable,
} from "./test-run.ts";

// Platform: the GitHub Actions in-process job sets BASE for its whole step, coverage run included.
delete process.env.BASE;

function real(path: string | undefined): string | undefined {
  try {
    return path === undefined ? undefined : realpathSync.native(path);
  } catch {
    return undefined;
  }
}

function tryIgnore(step: () => void): void {
  try {
    step();
  } catch (error) {
    void error;
  }
}

function runnerGone(testRunProcess: number): boolean {
  try {
    process.kill(testRunProcess, 0);
    return false;
  } catch (error) {
    return Reflect.get(Object(error), "code") !== "EPERM";
  }
}

function guard(runFolder: string, testRunProcess: number): void {
  writeFileSync(join(runFolder, teardownMark), "");
  const removeRunFolder = () =>
    tryIgnore(() => rmSync(runFolder, { recursive: true, force: true }));
  const removeIfRunnerGone = () => {
    if (runnerGone(testRunProcess)) removeRunFolder();
  };
  afterAll(removeIfRunnerGone);
  process.on("exit", removeIfRunnerGone);
  const stopBunTest = () => stopProcess(0, false, "SIGKILL");
  const watch = setInterval(() => {
    if (!runnerGone(testRunProcess)) return;
    clearInterval(watch);
    removeRunFolder();
    void stopLiveGroups().then(stopBunTest, stopBunTest);
  }, 500);
  watch.unref();
}

function stopLiveGroupsOnSignal(signal: NodeJS.Signals): void {
  void stopLiveGroups(0);
  process.off(signal, stopLiveGroupsOnSignal);
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
}

afterAll(() => stopLiveGroups());
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, stopLiveGroupsOnSignal);

holdTestOutput();
process.env[faultResultStoreVariable] = "off";

const runFolder = real(process.env[testRunFolderVariable]);
const temp = real(process.env.TMPDIR);
const testRunProcess = Number(process.env[testRunProcessVariable]);
const inPackageScriptUnderCi =
  process.env.CI === "true" && process.env.npm_lifecycle_event !== undefined;
if (
  Number.isInteger(testRunProcess) &&
  testRunProcess > 0 &&
  runFolder !== undefined &&
  temp !== undefined &&
  insideFolder(temp, runFolder)
)
  guard(runFolder, testRunProcess);
else if (inPackageScriptUnderCi)
  throw new Error(
    "bun test started without the test-run command of packages/test-support in a package script under CI, so its tests and their children would write to the system temp folder. Repair: make the package's test script test-run tests, and pass test paths and bun test options after it.",
  );
else
  process.stderr.write(
    "Warning: bun test started without the test-run command of packages/test-support, so child processes can write outside a test run folder, into the system temp folder. bun run test in a package, or bun run test:quick at the root, is the guarded route.\n",
  );

const lateFailureWaitMilliseconds = 1_000;

async function guardLateFailures(): Promise<void> {
  if (
    Number.isInteger(testRunProcess) &&
    testRunProcess > 0 &&
    runnerGone(testRunProcess)
  )
    return;
  const settled = Promise.withResolvers<void>();
  setTimeout(settled.resolve, lateFailureWaitMilliseconds);
  await settled.promise;
  const exitCode = process.exitCode;
  if (exitCode !== undefined && exitCode !== 0)
    throw new Error(
      refusalLine({
        cause: `test-run: a test left process.exitCode set to ${String(exitCode)}.`,
        repair:
          "avoid setting process.exitCode in tests; fail with an assertion or throw instead.",
        docs: refusalDocsUrl({ page: "test-run" }),
      }),
    );
}

afterAll(guardLateFailures, { timeout: lateFailureWaitMilliseconds + 1_000 });
