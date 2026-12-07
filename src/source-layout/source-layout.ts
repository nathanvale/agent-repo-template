import { basename } from "node:path";
import { gitEnvironment } from "../../scripts/git-environment.ts";
import {
  dropPurePathRenameBlocks,
  escapeVariants,
  type MoveChangedLine,
  parseMoveDiffEntries,
  parseMoveDiffFindings,
  parseRenamesOutput,
  type SrcRenamesResult,
} from "./changes.ts";

export { type MoveChangedLine, parseMoveDiffFindings };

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

function defaultGitRunner(
  root: string,
  args: readonly string[],
): GitCommandOutput {
  const result = Bun.spawnSync(["git", "-C", root, ...args], {
    env: gitEnvironment(process.env),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: result.exitCode,
    signalCode:
      result.signalCode === undefined ? null : String(result.signalCode),
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

function failureDetail(output: GitCommandOutput, fallback: string): string {
  if (output.signalCode !== null) return `signal ${output.signalCode}`;
  const trimmed = output.stderr.trim();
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

export function checkMoveUnchanged(
  root: string,
  base: string,
  runGit: GitCommandRunner = defaultGitRunner,
): MoveUnchangedResult {
  const baseResult = runGit(root, ["merge-base", base, "HEAD"]);
  if (baseResult.signalCode !== null || baseResult.exitCode !== 0) {
    return {
      kind: "git-failed",
      detail: failureDetail(baseResult, `git merge-base ${base} HEAD failed`),
    };
  }
  const mergeBase = baseResult.stdout.trim();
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
  const findings = dropPurePathRenameBlocks(
    parseMoveDiffEntries(diffResult.stdout),
    renamesResult.renames,
  );
  if (findings.length > 0) {
    return { kind: "changed", mergeBase, findings };
  }
  return { kind: "unchanged", mergeBase };
}
