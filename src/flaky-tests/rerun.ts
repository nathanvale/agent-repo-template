import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ProgramsCapability } from "agent-cli-kernel";
import { programDetails } from "agent-cli-kernel/addons/programs";
import type { PathBoundary } from "../shared/programs.ts";
import { checkoutRoot } from "../shared/programs.ts";
import type { FlakyTest } from "./report.ts";
import { junitTestRuns, readFlakyTests } from "./report.ts";
import type { ObservedTest, Ratchet, TestKey } from "./rules.ts";
import { alwaysFailing, disagreeing, observedTests, ratchet } from "./rules.ts";

export const rerunCount = 3;

const testScriptPrefix =
  /^(?:bun\s+scripts\/test-run\.ts|test-run|bun\s+test)(?:\s+(.*))?$/;
const argTokenPattern = /'([^']*)'|"([^"]*)"|(\S+)/g;
const seedPattern = /--seed=(\d+)/;
const rerunMilliseconds = 900_000;
const outputLimitBytes = 4_194_304;
const shutdownMilliseconds = 5_000;

type TestedPackage = {
  readonly name: string;
  readonly folder: string;
  readonly testArgs: readonly string[];
};

export type PackageRerun = {
  readonly package: string;
  readonly folder: string;
  readonly seed: string | null;
  readonly observed: readonly ObservedTest[];
};

export type Detection =
  | {
      readonly kind: "detected";
      readonly root: string;
      readonly packages: readonly PackageRerun[];
      readonly flaky: readonly TestKey[];
      readonly failing: readonly TestKey[];
      readonly change: Ratchet;
      readonly recorded: readonly FlakyTest[];
    }
  | { readonly kind: "run-failed"; readonly detail: string }
  | { readonly kind: "scope-missing" }
  | { readonly kind: "unknown-package"; readonly names: readonly string[] }
  | { readonly kind: "file-unreadable"; readonly detail: string };

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Reflect.get(value, key)
    : undefined;
}

function splitArgs(raw: string): string[] {
  return [...raw.matchAll(argTokenPattern)]
    .map((match) => match[1] ?? match[2] ?? match[3] ?? "")
    .filter((arg) => arg !== "");
}

function testArgsOf(root: string, script: unknown): string[] {
  if (typeof script === "string") {
    const match = testScriptPrefix.exec(script.trim());
    if (match !== null) return splitArgs(match[1] ?? "");
  }
  return existsSync(join(root, "generated-repository"))
    ? ["--path-ignore-patterns", "generated-repository/**"]
    : [];
}

function rootPackageIn(
  root: string,
):
  | { readonly ok: true; readonly tested: TestedPackage }
  | { readonly ok: false; readonly detail: string } {
  const manifestPath = join(root, "package.json");
  if (!existsSync(manifestPath))
    return { ok: false, detail: `${root}: package.json is missing` };
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    return {
      ok: false,
      detail: `${manifestPath} is not JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const name = field(manifest, "name");
  if (typeof name !== "string" || name === "")
    return { ok: false, detail: `${manifestPath} has no string "name"` };
  return {
    ok: true,
    tested: {
      name,
      folder: root,
      testArgs: testArgsOf(root, field(field(manifest, "scripts"), "test")),
    },
  };
}

type RanProgram = Extract<
  Awaited<ReturnType<ProgramsCapability["inspect"]>>,
  { readonly kind: "ran" }
>;

function runFailure(
  tested: TestedPackage,
  report: string,
  result: RanProgram,
): string | null {
  if (programDetails(result)?.timedOut === true)
    return `${tested.name}: bun test timed out after ${String(rerunMilliseconds)} ms`;
  if (result.outputTruncated)
    return `${tested.name}: bun test printed more than ${String(outputLimitBytes)} bytes, so its output was truncated`;
  if (!result.terminationConfirmed)
    return `${tested.name}: bun test termination was not confirmed`;
  if (!existsSync(report)) {
    const stderr = result.stderr.trim();
    return `${tested.name}: bun test exited ${String(result.exitCode)} without a JUnit report${stderr === "" ? "" : `: ${stderr.slice(-2_000)}`}`;
  }
  return null;
}

function readObservedReport(
  tested: TestedPackage,
  report: string,
  result: Awaited<ReturnType<ProgramsCapability["inspect"]>>,
):
  | { readonly kind: "ran"; readonly rerun: PackageRerun }
  | { readonly kind: "failed"; readonly detail: string } {
  if (result.kind === "not-started")
    return {
      kind: "failed",
      detail: `${tested.name}: bun test could not run: ${result.program} could not start (${result.code}): ${result.message}`,
    };
  const failure = runFailure(tested, report, result);
  if (failure !== null) return { kind: "failed", detail: failure };
  try {
    const observed = observedTests(
      tested.name,
      junitTestRuns(readFileSync(report, "utf8")),
    );
    return {
      kind: "ran",
      rerun: {
        package: tested.name,
        folder: ".",
        seed:
          seedPattern.exec(`${result.stdout}\n${result.stderr}`)?.[1] ?? null,
        observed,
      },
    };
  } catch (error) {
    return {
      kind: "failed",
      detail: `${tested.name}: invalid or truncated JUnit report: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function rerunPackage(
  programs: Pick<ProgramsCapability, "inspect">,
  parsePath: PathBoundary,
  tested: TestedPackage,
  scratch: string,
): Promise<
  | { readonly kind: "ran"; readonly rerun: PackageRerun }
  | { readonly kind: "failed"; readonly detail: string }
> {
  const env = Bun.which("env");
  if (env === null)
    return { kind: "failed", detail: "the env program is not on PATH" };
  const runFolder = realpathSync.native(
    mkdtempSync(join(scratch, "test-run-")),
  );
  const reportFolder = join(scratch, "reports");
  mkdirSync(reportFolder, { recursive: true });
  const report = join(reportFolder, `${tested.name.replace(/\W/g, "-")}.xml`);
  const result = await programs.inspect({
    executable: parsePath(env),
    args: [
      `TMPDIR=${runFolder}`,
      `TMP=${runFolder}`,
      `TEMP=${runFolder}`,
      `STATE_TEST_DIR=${runFolder}`,
      `TEST_RUN_FOLDER=${runFolder}`,
      `TEST_RUN_PID=${String(process.pid)}`,
      process.execPath,
      `--cwd=${tested.folder}`,
      "test",
      ...tested.testArgs,
      `--rerun-each=${String(rerunCount)}`,
      "--randomize",
      "--reporter=junit",
      `--reporter-outfile=${report}`,
    ],
    timeoutMilliseconds: rerunMilliseconds,
    outputLimitBytes,
    shutdownMilliseconds,
  });
  rmSync(runFolder, { recursive: true, force: true });
  return readObservedReport(tested, report, result);
}

export type DetectionInput = {
  readonly "--root"?: string | undefined;
  readonly "--package"?: readonly string[] | undefined;
  readonly "--all"?: boolean | undefined;
};

export async function detectFlakyTests(
  programs: Pick<ProgramsCapability, "inspect">,
  parsePath: PathBoundary,
  input: DetectionInput,
): Promise<Detection> {
  const root = resolve(input["--root"] ?? checkoutRoot);
  const only = input["--package"] ?? [];
  if (input["--all"] !== true && only.length === 0)
    return { kind: "scope-missing" };
  let recorded: FlakyTest[];
  try {
    recorded = readFlakyTests(root);
  } catch (error) {
    return {
      kind: "file-unreadable",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  const foundPackage = rootPackageIn(root);
  if (!foundPackage.ok)
    return { kind: "run-failed", detail: foundPackage.detail };
  const { tested } = foundPackage;
  const unknown = only.filter((name) => name !== tested.name);
  if (unknown.length > 0) return { kind: "unknown-package", names: unknown };
  const scratch = mkdtempSync(join(tmpdir(), "flaky-tests-"));
  let ran: Awaited<ReturnType<typeof rerunPackage>>;
  try {
    ran = await rerunPackage(programs, parsePath, tested, scratch);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (ran.kind === "failed") return { kind: "run-failed", detail: ran.detail };
  const packages = [ran.rerun];
  const observed = ran.rerun.observed;
  const flaky = disagreeing(observed);
  return {
    kind: "detected",
    root,
    packages,
    flaky,
    failing: alwaysFailing(observed),
    change: ratchet(recorded, flaky, [tested.name]),
    recorded,
  };
}
