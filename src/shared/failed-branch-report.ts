import { formatCommandPath } from "./command-path.ts";

const DEFAULT_MAX_INSPECTED_BRANCHES = 20;
const DECIMAL_COUNT_PATTERN = /^\d+$/;

interface FailedBranchGitResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

type FailedBranchGitRunner = (
  cwd: string,
  args: readonly string[],
) => FailedBranchGitResult;

type BranchCommitCount =
  | { readonly kind: "counted"; readonly count: number }
  | { readonly kind: "unknown"; readonly reason: string };

export interface FailedBranchReport {
  readonly total: number;
  readonly omitted: number;
  readonly branches: readonly {
    readonly branch: string;
    readonly targetPrefix: string;
    readonly uniqueCommits:
      | { readonly kind: "counted"; readonly count: number }
      | { readonly kind: "unknown"; readonly reason: string };
  }[];
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function extractFailedTargetPrefix(
  branch: string,
  branchPrefix: "template-upgrade/" | "pin-move/",
): string | undefined {
  if (!branch.startsWith(branchPrefix)) return undefined;
  const suffix = branch.slice(branchPrefix.length);
  const match = /^([0-9a-f]{7,40})-failed-.+$/.exec(suffix);
  return match?.[1];
}

function countUniqueCommits(
  repository: string,
  branch: string,
  runGit: FailedBranchGitRunner,
): BranchCommitCount {
  const result = runGit(repository, ["rev-list", "--count", `HEAD..${branch}`]);
  const text = result.stdout.trim();
  if (result.ok && DECIMAL_COUNT_PATTERN.test(text)) {
    const count = Number.parseInt(text, 10);
    if (Number.isSafeInteger(count) && count >= 0) {
      return { kind: "counted", count };
    }
  }
  const detail = result.stderr.trim();
  return {
    kind: "unknown",
    reason: detail === "" ? "could not count unique commits" : detail,
  };
}

function isOlderTarget(
  sourceRepository: string,
  targetPrefix: string,
  targetCommit: string,
  runGit: FailedBranchGitRunner,
  cache: Map<string, boolean>,
): boolean {
  if (targetCommit.startsWith(targetPrefix)) return false;
  const cached = cache.get(targetPrefix);
  if (cached !== undefined) return cached;
  const check = runGit(sourceRepository, [
    "merge-base",
    "--is-ancestor",
    targetPrefix,
    targetCommit,
  ]);
  cache.set(targetPrefix, check.ok);
  return check.ok;
}

export function findFailedBranchReport(options: {
  readonly repository: string;
  readonly sourceRepository: string;
  readonly targetCommit: string;
  readonly branchPrefix: "template-upgrade/" | "pin-move/";
  readonly runGit: (
    cwd: string,
    args: readonly string[],
  ) => {
    readonly ok: boolean;
    readonly stdout: string;
    readonly stderr: string;
  };
  readonly maxInspected?: number;
}): FailedBranchReport {
  const {
    repository,
    sourceRepository,
    targetCommit,
    branchPrefix,
    runGit,
    maxInspected = DEFAULT_MAX_INSPECTED_BRANCHES,
  } = options;
  const listed = runGit(repository, [
    "for-each-ref",
    "--format=%(refname:short)",
    `refs/heads/${branchPrefix}*`,
  ]);
  if (!listed.ok) {
    return { total: 0, omitted: 0, branches: Object.freeze([]) };
  }
  const ancestorCache = new Map<string, boolean>();
  const matched: { readonly branch: string; readonly targetPrefix: string }[] =
    [];
  for (const rawLine of listed.stdout.split("\n")) {
    const branch = rawLine.trim();
    if (branch === "") continue;
    const targetPrefix = extractFailedTargetPrefix(branch, branchPrefix);
    if (targetPrefix === undefined) continue;
    if (
      !isOlderTarget(
        sourceRepository,
        targetPrefix,
        targetCommit,
        runGit,
        ancestorCache,
      )
    ) {
      continue;
    }
    matched.push({ branch, targetPrefix });
  }
  matched.sort((left, right) => compareText(left.branch, right.branch));
  const limit = Math.max(0, maxInspected);
  const inspected = matched.slice(0, limit).map(({ branch, targetPrefix }) => ({
    branch,
    targetPrefix,
    uniqueCommits: countUniqueCommits(repository, branch, runGit),
  }));
  return {
    total: matched.length,
    omitted: Math.max(0, matched.length - inspected.length),
    branches: Object.freeze(inspected),
  };
}

function describeCommitCount(uniqueCommits: BranchCommitCount): string {
  switch (uniqueCommits.kind) {
    case "counted":
      return uniqueCommits.count === 1
        ? "1 unique commit"
        : `${uniqueCommits.count} unique commits`;
    case "unknown":
      return `unique commits unknown (${uniqueCommits.reason})`;
    default: {
      const exhaustive: never = uniqueCommits;
      return exhaustive;
    }
  }
}

export function formatFailedBranchReport(options: {
  readonly repository: string;
  readonly report: FailedBranchReport;
}): readonly string[] {
  const { repository, report } = options;
  if (report.total === 0) return Object.freeze([]);
  const repoCommand = formatCommandPath(repository);
  const lines = [
    `Older failed-attempt branches (${report.total}; never auto-deleted):`,
    ...report.branches.map((entry) => {
      const summary = describeCommitCount(entry.uniqueCommits);
      const branchArg = formatCommandPath(entry.branch);
      return `  - ${entry.branch} (${summary}): inspect with git -C ${repoCommand} log HEAD..${branchArg}; remove if unneeded with git -C ${repoCommand} branch -d ${branchArg}`;
    }),
  ];
  if (report.omitted > 0) {
    lines.push(
      `  ... and ${report.omitted} more older failed-attempt branch(es).`,
    );
  }
  return Object.freeze(lines);
}
