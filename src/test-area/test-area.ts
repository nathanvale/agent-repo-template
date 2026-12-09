import { type Dirent, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  startChild,
  streamErrorMessage,
} from "../../scripts/process-runner.ts";
import { readRepository, type TestArea } from "../../scripts/repository.ts";
import { doctor, formatDoctorReport } from "../doctor/doctor.ts";

function isTest(name: string): boolean {
  return name.endsWith(".test.ts");
}

function holdsTests(directory: string): boolean {
  return (
    existsSync(directory) &&
    readdirSync(directory, { recursive: true, encoding: "utf8" }).some(isTest)
  );
}

function entries(directory: string): Dirent[] {
  return existsSync(directory)
    ? readdirSync(directory, { withFileTypes: true })
    : [];
}

// Platform: bun test reads a path without a ./ prefix as a substring filter, so
// "tests/area" would also run tests/area-seam.test.ts.
function testFiles(root: string, directory: string): string[] {
  return entries(join(root, directory))
    .filter((entry) => entry.isFile() && isTest(entry.name))
    .map((entry) => `./${directory}/${entry.name}`);
}

function pathsOf(root: string, { holds, folder }: TestArea): string[] {
  if (holds === "files") return testFiles(root, folder);
  return holdsTests(join(root, folder)) ? [`./${folder}`] : [];
}

type Candidate = {
  readonly name: string;
  readonly folder: string;
  readonly paths: string[];
};

function subfolderAreas(root: string, { folder }: TestArea): Candidate[] {
  return entries(join(root, folder))
    .filter(
      (entry) =>
        entry.isDirectory() && holdsTests(join(root, folder, entry.name)),
    )
    .map((entry) => {
      const subfolder = `${folder}/${entry.name}`;

      return { name: entry.name, folder: subfolder, paths: [`./${subfolder}`] };
    });
}

function runnable(root: string, area: TestArea): Candidate[] {
  const own = {
    name: area.name,
    folder: area.folder,
    paths: pathsOf(root, area),
  };
  return [own, ...(area.subfolders ? subfolderAreas(root, area) : [])].filter(
    (candidate) => candidate.paths.length > 0,
  );
}

export class RepositoryUnreadableError extends Error {}

function readAreas(root: string): readonly TestArea[] {
  try {
    return readRepository(root).testAreas;
  } catch (error) {
    throw new RepositoryUnreadableError(
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }
}

function areas(root: string): {
  known: Map<string, string[]>;
  empty: string[];
  shared: string[];
} {
  const declared = readAreas(root).map((area) => ({
    area,
    entries: runnable(root, area),
  }));
  const candidates = declared.flatMap(({ entries }) => entries);
  const folders = Map.groupBy(candidates, (candidate) => candidate.name);

  return {
    known: new Map(
      candidates.map((candidate) => [candidate.name, candidate.paths]),
    ),
    empty: declared
      .filter(({ entries }) => entries.length === 0)
      .map(({ area }) => `${area.name} (${area.folder})`),
    shared: [...folders].flatMap(([name, named]) =>
      named.length > 1
        ? [`${name} (${named.map((candidate) => candidate.folder).join(", ")})`]
        : [],
    ),
  };
}

export type TestAreaOutcome =
  | { readonly kind: "empty"; readonly areas: readonly string[] }
  | { readonly kind: "shared"; readonly areas: readonly string[] }
  | {
      readonly kind: "unknown";
      readonly area: string;
      readonly valid: readonly string[];
    }
  | { readonly kind: "not-ready"; readonly report: string }
  | {
      readonly kind: "passed";
      readonly area: string;
      readonly paths: readonly string[];
      readonly output: string;
    }
  | {
      readonly kind: "failed";
      readonly area: string;
      readonly paths: readonly string[];
      readonly exitCode: number;
      readonly output: string;
    };

export async function runTestArea(
  root: string,
  area: string,
  options: readonly string[] = [],
): Promise<TestAreaOutcome> {
  const { known, empty, shared } = areas(root);
  if (empty.length > 0) return { kind: "empty", areas: empty };
  if (shared.length > 0) return { kind: "shared", areas: shared };
  const paths = known.get(area);
  if (paths === undefined)
    return { kind: "unknown", area, valid: [...known.keys()].sort() };
  const readiness = await doctor(root);
  const report = formatDoctorReport(readiness);
  if (!readiness.ready) return { kind: "not-ready", report };
  const finished = await startChild(
    [process.execPath, "scripts/test-run.ts", ...paths, ...options],
    { cwd: root, env: process.env, ownGroup: false },
  ).finished;
  const testOutput = `${finished.stdout}${finished.stderr}`;
  switch (finished.kind) {
    case "exited":
      return finished.exitCode === 0
        ? { kind: "passed", area, paths, output: `${report}${testOutput}` }
        : {
            kind: "failed",
            area,
            paths,
            exitCode: finished.exitCode,
            output: testOutput,
          };
    case "stream-error": {
      const prefix = testOutput === "" ? "" : `${testOutput}\n`;
      return {
        kind: "failed",
        area,
        paths,
        exitCode: 1,
        output: `${prefix}${streamErrorMessage(finished)}\n`,
      };
    }
    default: {
      const unhandled: never = finished;
      throw new Error(`Unhandled child outcome: ${String(unhandled)}`);
    }
  }
}

export async function testArea(
  root: string,
  args: readonly string[],
): Promise<number> {
  const [area, ...options] = args;
  const outcome = await runTestArea(root, area ?? "", options);
  switch (outcome.kind) {
    case "empty":
      process.stderr.write(
        `repository.json has test areas with no test file: ${outcome.areas.join(", ")}. Repair: restore their tests, or remove them from testAreas.\n`,
      );
      return 1;
    case "shared":
      process.stderr.write(
        `repository.json gives one test area name to several folders: ${outcome.areas.join("; ")}. Repair: rename an area in testAreas, or a subfolder.\n`,
      );
      return 1;
    case "unknown":
      process.stderr.write(
        `Usage: bun run test:area <area> [bun test options]. ${area === undefined ? "No area given" : `Unknown area "${area}"`}. Valid areas: ${outcome.valid.join(", ")}.\n`,
      );
      return 2;
    case "not-ready":
      process.stdout.write(outcome.report);
      return 1;
    case "passed":
      process.stdout.write(outcome.output);
      return 0;
    case "failed":
      process.stdout.write(outcome.output);
      return outcome.exitCode;
  }
}
