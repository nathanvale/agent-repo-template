import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readChangesets } from "@changesets/read";
import type { ParsedPath, ProgramsCapability } from "agent-cli-kernel";
import {
  gitHardening,
  repositoryLocation,
} from "../../scripts/git-environment.ts";
import { isMajorWithoutAction } from "../shared/changesets.ts";
import type { PathBoundary, ProgramRun } from "../shared/programs.ts";
import { resolveCheckoutRoot, runProgram } from "../shared/programs.ts";
import {
  changesetId,
  isChangesetPath,
  isGatedTemplatePath,
  nulSeparated,
} from "./rules.ts";

const gitMilliseconds = 60_000;
export const defaultChangesetsBase = "origin/main";
const missingRepairs = {
  git: "Install git so it is on PATH.",
  env: "Install the system env program (part of coreutils) so it is on PATH.",
} as const;
export const stationMissingRepair =
  "Install the missing program so it is on PATH: git, or the system env program (part of coreutils).";
const fetchRepair = (base: string) =>
  `run git fetch for ${base} (unshallow a shallow clone), then run changesets gate again.`;
const notRepositoryRepair =
  "pass --root a git checkout (this folder is not a repository git can open), then run changesets gate again.";
export const actionRepair =
  "add a line after the summary that starts with `Action: ` and tells the reader of the major change what to do, then run changesets gate again.";
export const addRepair =
  "run bun run --bun changeset add, then git add .changeset. For a change with no consumer effect, run bun run --bun changeset add --empty instead.";

const scratchRepair =
  "free space in the temporary folder, or point TMPDIR at a writable folder, then run changesets gate again.";
const unreadableRepair = (path: string) =>
  `fix the front matter of ${path} (an empty changeset is "---" then "---"), or delete it, then run changesets gate again.`;

type Scratch =
  | { readonly ok: true; readonly folder: string }
  | { readonly ok: false; readonly detail: string };

type ReadResult =
  | {
      readonly ok: true;
      readonly changesets: readonly string[];
      readonly majorWithoutAction: readonly string[];
    }
  | {
      readonly ok: false;
      readonly cause:
        | "DOMAIN_CHANGESET_UNREADABLE"
        | "DOMAIN_CHANGESETS_SCRATCH_FAILED";
      readonly path: string;
      readonly detail: string;
    };

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function makeScratch(root: string, paths: readonly string[]): Scratch {
  let folder: string | undefined;
  try {
    folder = mkdtempSync(join(tmpdir(), "changesets-gate-"));
    mkdirSync(join(folder, ".changeset", "pre"), { recursive: true });
    for (const path of paths)
      copyFileSync(join(root, path), join(folder, path));
    return { ok: true, folder };
  } catch (error) {
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
    return { ok: false, detail: describe(error) };
  }
}

async function unreadablePath(
  root: string,
  paths: readonly string[],
): Promise<string> {
  for (const path of paths) {
    const scratch = makeScratch(root, [path]);
    if (!scratch.ok) continue;
    try {
      await readChangesets(scratch.folder);
    } catch {
      return path;
    } finally {
      rmSync(scratch.folder, { recursive: true, force: true });
    }
  }
  return ".changeset";
}

async function readAddedChangesets(
  root: string,
  paths: readonly string[],
): Promise<ReadResult> {
  const added = paths.filter(
    (path) => isChangesetPath(path) && existsSync(join(root, path)),
  );
  const scratch = makeScratch(root, added);
  if (!scratch.ok)
    return {
      ok: false,
      cause: "DOMAIN_CHANGESETS_SCRATCH_FAILED",
      path: tmpdir(),
      detail: scratch.detail,
    };
  try {
    const parsed = await readChangesets(scratch.folder);
    const read = new Set(parsed.map((changeset) => changeset.id));
    const lacking = new Set(
      parsed.filter(isMajorWithoutAction).map((changeset) => changeset.id),
    );
    return {
      ok: true,
      changesets: added.filter((path) => read.has(changesetId(path))),
      majorWithoutAction: added.filter((path) =>
        lacking.has(changesetId(path)),
      ),
    };
  } catch (error) {
    return {
      ok: false,
      cause: "DOMAIN_CHANGESET_UNREADABLE",
      path: await unreadablePath(root, added),
      detail: describe(error),
    };
  } finally {
    rmSync(scratch.folder, { recursive: true, force: true });
  }
}

type Changes =
  | {
      readonly ok: true;
      readonly paths: readonly string[];
      readonly changesetPaths: readonly string[];
    }
  | {
      readonly ok: false;
      readonly detail: string;
      readonly repair?: string;
    };

function keepRunRepairOrOutsideRepository(
  failed: Extract<ProgramRun, { readonly ok: false }>,
): Changes {
  return { ...failed, repair: failed.repair ?? notRepositoryRepair };
}

async function changedPaths(
  git: (args: readonly string[]) => Promise<ProgramRun>,
  base: string,
): Promise<Changes> {
  const inside = await git(["rev-parse", "--show-toplevel"]);
  if (!inside.ok) return keepRunRepairOrOutsideRepository(inside);
  const mergeBase = await git(["merge-base", base, "HEAD"]);
  if (!mergeBase.ok) return mergeBase;
  const since = mergeBase.stdout.trim();
  const diff = [
    "diff",
    "--ignore-submodules=none",
    "--no-renames",
    "-z",
    "--name-only",
    "--no-relative",
  ];
  const paths = new Set<string>();
  const workingTree = new Set<string>();
  for (const range of [[since, "HEAD"], ["--cached", since], [since]]) {
    const listed = await git([...diff, ...range]);
    if (!listed.ok) return listed;
    for (const path of nulSeparated(listed.stdout)) {
      paths.add(path);
      if (range.length === 1) workingTree.add(path);
    }
  }
  const untracked = await git([
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
    "--full-name",
    "--",
    ":(top).changeset",
  ]);
  if (!untracked.ok) return untracked;
  for (const path of nulSeparated(untracked.stdout)) {
    paths.add(path);
    workingTree.add(path);
  }
  return {
    ok: true,
    paths: [...paths],
    changesetPaths: [...workingTree].filter(isChangesetPath),
  };
}

function summary(base: string, gated: number, changesets: number): string {
  return gated === 0
    ? `No gated path changed since ${base}.`
    : `${String(gated)} gated path(s) changed with ${String(changesets)} changeset(s).`;
}

function missingProgram():
  | { git: string; env: string }
  | keyof typeof missingRepairs {
  const git = Bun.which("git");
  if (git === null) return "git";
  const env = Bun.which("env");
  return env === null ? "env" : { git, env };
}

function gitRunner(
  programs: ProgramsCapability,
  env: ParsedPath,
  git: string,
  root: string,
): (args: readonly string[]) => Promise<ProgramRun> {
  const unset = repositoryLocation.flatMap((name) => ["-u", name]);
  const hardening = Object.entries(gitHardening).map(
    ([name, value]) => `${name}=${value}`,
  );
  return (args) =>
    runProgram(
      programs,
      env,
      [...unset, ...hardening, git, "-C", root, ...args],
      gitMilliseconds,
    );
}

function gateTargets(input: {
  readonly "--root"?: string | undefined;
  readonly "--base"?: string | undefined;
}): { readonly root: string; readonly base: string } {
  return {
    root: resolveCheckoutRoot(input["--root"]),
    base: input["--base"] ?? defaultChangesetsBase,
  };
}

function readFailureMessage(read: {
  readonly cause:
    | "DOMAIN_CHANGESETS_SCRATCH_FAILED"
    | "DOMAIN_CHANGESET_UNREADABLE";
  readonly path: string;
  readonly detail: string;
}): string {
  return read.cause === "DOMAIN_CHANGESETS_SCRATCH_FAILED"
    ? `Changesets gate could not make a scratch folder in ${read.path}: ${read.detail}. Repair: ${scratchRepair}`
    : `The changeset ${read.path} cannot be read as a changeset: ${read.detail}. Repair: ${unreadableRepair(read.path)}`;
}

export type ChangesetsGateOutcome =
  | {
      readonly ok: true;
      readonly message: string;
      readonly data: {
        readonly base: string;
        readonly gatedPaths: number;
        readonly changesets: readonly string[];
      };
    }
  | {
      readonly ok: false;
      readonly causeCode:
        | "DOMAIN_PROGRAM_MISSING"
        | "DOMAIN_CHANGESETS_GIT_FAILED"
        | "DOMAIN_CHANGESETS_SCRATCH_FAILED"
        | "DOMAIN_CHANGESET_UNREADABLE"
        | "DOMAIN_CHANGESET_MISSING"
        | "DOMAIN_CHANGESET_ACTION_MISSING";
      readonly message: string;
    };

export async function executeChangesetsGate(
  programs: ProgramsCapability,
  parsePath: PathBoundary,
  input: {
    readonly "--root"?: string | undefined;
    readonly "--base"?: string | undefined;
  },
): Promise<ChangesetsGateOutcome> {
  const { root, base } = gateTargets(input);
  const found = missingProgram();
  if (typeof found === "string")
    return {
      ok: false,
      causeCode: "DOMAIN_PROGRAM_MISSING",
      message: `${found} is not on PATH. Repair: ${missingRepairs[found]}`,
    };
  const changes = await changedPaths(
    gitRunner(programs, parsePath(found.env), found.git, root),
    base,
  );
  if (!changes.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_CHANGESETS_GIT_FAILED",
      message: `${changes.detail}. Repair: ${changes.repair ?? fetchRepair(base)}`,
    };
  const gated = changes.paths.filter(isGatedTemplatePath);
  const read =
    gated.length === 0
      ? { ok: true as const, changesets: [], majorWithoutAction: [] }
      : await readAddedChangesets(root, changes.changesetPaths);
  if (!read.ok)
    return {
      ok: false,
      causeCode: read.cause,
      message: readFailureMessage(read),
    };
  const changesets = read.changesets;
  const [firstGated] = gated;
  if (firstGated !== undefined && changesets.length === 0)
    return {
      ok: false,
      causeCode: "DOMAIN_CHANGESET_MISSING",
      message: `This branch changes ${String(gated.length)} gated path(s) (first: ${JSON.stringify(firstGated)}) and adds no changeset. Repair: ${addRepair}`,
    };
  const [firstLacking] = read.majorWithoutAction;
  if (firstLacking !== undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_CHANGESET_ACTION_MISSING",
      message: `The major changeset ${firstLacking} has no line after its first that starts with \`Action: \`. Repair: ${actionRepair}`,
    };
  return {
    ok: true,
    message: summary(base, gated.length, changesets.length),
    data: { base, gatedPaths: gated.length, changesets },
  };
}
