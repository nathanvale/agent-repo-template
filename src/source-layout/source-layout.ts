import { basename, join } from "node:path";
import { gitEnvironment } from "../../scripts/git-environment.ts";
import {
  type ChildSession,
  startChildSession,
} from "../../scripts/process-runner.ts";
import {
  escapeVariants,
  type MoveChangedLine,
  parseMoveDiffEntries,
  parseRenamesOutput,
  refusePathRenameBlocks,
  type SrcRenamesResult,
} from "./changes.ts";
import { checkFolds, type FoldCheckResult } from "./fold.ts";
import {
  type ContentReader,
  type FileContent,
  type FileRevision,
  type FormatOutcome,
  type FormatRunner,
  judgeRefusedFiles,
  type FileRefusal,
} from "./formatted-file.ts";

export {
  type ContentReader,
  type FormatRunner,
  type MoveChangedLine,
  type FileRefusal,
};

export interface GitCommandOutput {
  readonly exitCode: number;
  readonly signalCode: string | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type GitCommandRunner = (
  root: string,
  args: readonly string[],
) => GitCommandOutput;

export interface MoveUnchangedSeams {
  readonly runGit: GitCommandRunner;
  readonly readContent: ContentReader;
  readonly format: FormatRunner;
}

export interface MoveUnchangedOptions {
  readonly folds: readonly string[];
}

export type PathsNamingResult =
  | {
      readonly kind: "ok";
      readonly needle: string;
      readonly paths: readonly string[];
    }
  | {
      readonly kind: "invalid-path";
      readonly detail: string;
    }
  | {
      readonly kind: "git-failed";
      readonly detail: string;
    };

export type MoveUnchangedResult =
  | {
      readonly kind: "unchanged";
      readonly mergeBase: string;
    }
  | {
      readonly kind: "changed";
      readonly mergeBase: string;
      readonly findings: readonly MoveChangedLine[];
      readonly fileRefusals: readonly FileRefusal[];
    }
  | {
      readonly kind: "fold-refused";
      readonly detail: string;
    }
  | {
      readonly kind: "git-failed";
      readonly detail: string;
    };

const byCodeUnit = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function normalizeTargetPath(rawTarget: string): string {
  const normalized = rawTarget
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  return normalized === "." ? "" : normalized;
}

const gitLimitMilliseconds = 10_000;

function defaultGitRunner(
  root: string,
  args: readonly string[],
): GitCommandOutput {
  const result = Bun.spawnSync(["git", "-C", root, ...args], {
    env: gitEnvironment(process.env),
    stdout: "pipe",
    stderr: "pipe",
    timeout: gitLimitMilliseconds,
    killSignal: "SIGKILL",
  });
  return {
    exitCode: result.exitCode,
    signalCode:
      result.signalCode === undefined ? null : String(result.signalCode),
    stdout: result.stdout.toString(),
    stderr: result.exitedDueToTimeout
      ? `git ${args[0] ?? ""} did not finish within ${gitLimitMilliseconds} ms in ${root}; run it by hand there to see where it waits`
      : result.stderr.toString(),
  };
}

const biomeShim = "node_modules/.bin/biome";
const formatLimitMilliseconds = 30_000;
const formatRepair =
  "run bun install so node_modules/.bin/biome exists, make the file parse, then run bun run move:unchanged <base> again.";

async function readCheckoutContent(
  root: string,
  revision: FileRevision,
  path: string,
): Promise<FileContent> {
  if (revision.kind === "merge-base") {
    const output = defaultGitRunner(root, [
      "show",
      `${revision.commit}:${path}`,
    ]);
    if (output.signalCode !== null || output.exitCode !== 0) {
      return {
        kind: "missing",
        cause: `${path} could not be read at ${revision.commit}: ${failureDetail(output, "git show failed")}`,
      };
    }
    return { kind: "found", text: output.stdout };
  }
  try {
    return { kind: "found", text: await Bun.file(join(root, path)).text() };
  } catch (error) {
    return {
      kind: "missing",
      cause: `${path} could not be read from the working tree: ${errorText(error)}`,
    };
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function firstReason(stderr: string): string {
  const lines = stderr
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const reason = lines.find((line) => line.startsWith("×")) ?? lines[0] ?? "";
  return reason.replace(/^×\s*/, "").replace(/\.+$/, "");
}

// Platform: Biome 2 echoes an ignored or unknown file unchanged with exit 0 and
// names the reason on stderr, so only a clean exit with empty stderr counts.
async function formatWithBiome(
  root: string,
  path: string,
  text: string,
): Promise<FormatOutcome> {
  const failed = (detail: string): FormatOutcome => ({
    kind: "failed",
    cause: `Biome could not format ${path}: ${detail}. Repair: ${formatRepair}`,
  });
  const shim = join(root, biomeShim);
  if (!(await Bun.file(shim).exists())) return failed(`${shim} is missing`);
  let session: ChildSession | undefined;
  try {
    session = startChildSession(
      [process.execPath, shim, "format", `--stdin-file-path=${path}`],
      { cwd: root, limitMilliseconds: formatLimitMilliseconds },
    );
    const stdout = new Response(session.stdout).text();
    session.write(text);
    session.endInput();
    const [finished, formatted] = await Promise.all([session.finished, stdout]);
    if (finished.kind === "stream-error") {
      return failed(`stream ${finished.stream} failed`);
    }
    if (finished.timedOut) {
      return failed(`timed out after ${formatLimitMilliseconds} ms`);
    }
    if (finished.signalCode !== null) {
      return failed(`signal ${String(finished.signalCode)}`);
    }
    const reason = firstReason(finished.stderr);
    if (finished.exitCode !== 0 || reason.length > 0) {
      return failed(reason.length > 0 ? reason : `exit ${finished.exitCode}`);
    }
    return { kind: "formatted", text: formatted };
  } catch (error) {
    session?.stop();
    return failed(errorText(error));
  }
}

export const checkoutSeams: MoveUnchangedSeams = {
  runGit: defaultGitRunner,
  readContent: readCheckoutContent,
  format: formatWithBiome,
};

function failureDetail(output: GitCommandOutput, fallback: string): string {
  const trimmed = output.stderr.trim();
  if (output.signalCode !== null)
    return trimmed.length > 0
      ? `signal ${output.signalCode}: ${trimmed}`
      : `signal ${output.signalCode}`;
  return trimmed.length > 0 ? trimmed : `${fallback} (exit ${output.exitCode})`;
}

export function findPathsNaming(
  root: string,
  rawTarget: string,
  runGit: GitCommandRunner = defaultGitRunner,
): PathsNamingResult {
  const normalized = normalizeTargetPath(rawTarget);
  if (normalized.length === 0) {
    return {
      kind: "invalid-path",
      detail: `Path ${JSON.stringify(rawTarget)} normalises to an empty search needle. Repair: pass a non-empty repository-relative path, then run bun run paths:naming <path> again.`,
    };
  }
  const needles = new Set<string>(escapeVariants(normalized));
  const name = basename(normalized);
  if (name.length > 0 && name !== normalized) {
    for (const variant of escapeVariants(name)) needles.add(variant);
  }
  const patterns = [...needles].flatMap((needle) => ["-e", needle]);
  const output = runGit(root, [
    "grep",
    "--fixed-strings",
    "--files-with-matches",
    "-z",
    ...patterns,
  ]);
  if (output.signalCode !== null || output.exitCode > 1) {
    return {
      kind: "git-failed",
      detail: failureDetail(output, "git grep failed"),
    };
  }
  const paths =
    output.exitCode === 1
      ? []
      : [
          ...new Set(
            output.stdout.split("\0").filter((entry) => entry.length > 0),
          ),
        ].toSorted(byCodeUnit);
  return { kind: "ok", needle: normalized, paths };
}

function readSrcRenames(
  root: string,
  mergeBase: string,
  runGit: GitCommandRunner,
): SrcRenamesResult {
  const result = runGit(root, [
    "diff",
    "--find-renames",
    "--diff-filter=R",
    "--name-status",
    "--no-ext-diff",
    "-z",
    mergeBase,
    "--",
    "src",
  ]);
  if (result.signalCode !== null || result.exitCode !== 0) {
    return {
      kind: "git-failed",
      detail: failureDetail(result, `git diff ${mergeBase} -- src failed`),
    };
  }
  return parseRenamesOutput(result.stdout);
}

function readFolds(
  root: string,
  mergeBase: string,
  declared: readonly string[],
  seams: MoveUnchangedSeams,
): FoldCheckResult | { readonly kind: "git-failed"; readonly detail: string } {
  if (declared.length === 0) return { kind: "accepted", folds: new Map() };
  const result = seams.runGit(root, [
    "diff",
    "--find-renames",
    "--diff-filter=D",
    "--name-only",
    "--no-ext-diff",
    "-z",
    mergeBase,
    "--",
  ]);
  if (result.signalCode !== null || result.exitCode !== 0) {
    return {
      kind: "git-failed",
      detail: failureDetail(result, `git diff ${mergeBase} deletions failed`),
    };
  }
  return checkFolds(declared, {
    deletedPaths: new Set(
      result.stdout.split("\0").filter((path) => path.length > 0),
    ),
    committedAtHead: (path) => {
      const object = seams.runGit(root, ["cat-file", "-t", `HEAD:${path}`]);
      return (
        object.signalCode === null &&
        object.exitCode === 0 &&
        object.stdout.trim() === "blob"
      );
    },
  });
}

export async function checkMoveUnchanged(
  root: string,
  base: string,
  seams: MoveUnchangedSeams = checkoutSeams,
  options: MoveUnchangedOptions = { folds: [] },
): Promise<MoveUnchangedResult> {
  const { runGit } = seams;
  const baseResult = runGit(root, ["merge-base", base, "HEAD"]);
  if (baseResult.signalCode !== null || baseResult.exitCode !== 0) {
    return {
      kind: "git-failed",
      detail: failureDetail(baseResult, `git merge-base ${base} HEAD failed`),
    };
  }
  const mergeBase = baseResult.stdout.trim();
  const foldResult = readFolds(root, mergeBase, options.folds, seams);
  if (foldResult.kind !== "accepted") return foldResult;
  const diffResult = runGit(root, [
    "diff",
    "--find-renames",
    "--unified=0",
    "--no-color",
    "--no-ext-diff",
    mergeBase,
    "--",
    "tests",
  ]);
  if (diffResult.signalCode !== null || diffResult.exitCode !== 0) {
    return {
      kind: "git-failed",
      detail: failureDetail(
        diffResult,
        `git diff ${mergeBase} -- tests failed`,
      ),
    };
  }
  const renamesResult = readSrcRenames(root, mergeBase, runGit);
  if (renamesResult.kind === "git-failed") return renamesResult;
  const renames = new Map([...renamesResult.renames, ...foldResult.folds]);
  const { findings, fileRefusals } = await judgeRefusedFiles(
    refusePathRenameBlocks(parseMoveDiffEntries(diffResult.stdout), renames),
    {
      root,
      mergeBase,
      renames,
      readContent: seams.readContent,
      format: seams.format,
    },
  );
  if (findings.length > 0) {
    return { kind: "changed", mergeBase, findings, fileRefusals };
  }
  return { kind: "unchanged", mergeBase };
}
