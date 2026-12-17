import { realpathSync } from "node:fs";
import { basename, dirname } from "node:path";
import { CliError } from "../shared/cli-error.ts";
import { formatCommandPath, type ProcessEnvMap, runGitText } from "./git.ts";

export interface MainCheckoutRequest {
  readonly repository: string;
  readonly env?: ProcessEnvMap;
}

type CheckoutKind =
  | { readonly kind: "main-checkout" }
  | { readonly kind: "linked-worktree"; readonly mainCheckout: string };

function resolveRealGitPath(
  candidate: string,
  repository: string,
  label: string,
): string {
  try {
    return realpathSync(candidate);
  } catch (error) {
    throw new CliError(
      "repository_git_unreadable",
      `cannot resolve ${label} (${candidate}) for ${repository}`,
      `check git rev-parse --git-dir in ${formatCommandPath(repository)}, then rerun`,
      1,
      false,
      { cause: error },
    );
  }
}

function inspectCheckoutKind(request: MainCheckoutRequest): CheckoutKind {
  const { repository, env } = request;
  const output = runGitText(
    repository,
    ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
    {
      code: "repository_git_unreadable",
      message: `cannot inspect git worktree layout for ${repository}`,
      repair: `check git rev-parse --git-dir in ${formatCommandPath(repository)}, then rerun`,
      exitCode: 1,
      retrySafe: false,
    },
    { ...(env === undefined ? {} : { env }), access: "read" },
  );
  const lines = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const [gitDir, gitCommonDir] = lines;
  if (
    lines.length !== 2 ||
    gitDir === undefined ||
    gitCommonDir === undefined
  ) {
    throw new CliError(
      "repository_git_unreadable",
      `git returned an unexpected worktree layout for ${repository}`,
      `check git rev-parse --git-dir --git-common-dir in ${formatCommandPath(repository)}, then rerun`,
      1,
      false,
    );
  }
  const realGitDir = resolveRealGitPath(gitDir, repository, "git dir");
  const realCommonDir = resolveRealGitPath(
    gitCommonDir,
    repository,
    "git common dir",
  );
  if (realGitDir === realCommonDir) {
    return { kind: "main-checkout" };
  }
  const mainCheckout =
    basename(realCommonDir) === ".git" ? dirname(realCommonDir) : realCommonDir;
  return { kind: "linked-worktree", mainCheckout };
}

export function assertMainCheckoutWorktree(request: MainCheckoutRequest): void {
  const check = inspectCheckoutKind(request);
  switch (check.kind) {
    case "main-checkout":
      return;
    case "linked-worktree":
      throw new CliError(
        "repository_is_linked_worktree",
        `${request.repository} is a linked worktree, not the main checkout at ${check.mainCheckout}`,
        `pass --repository ${formatCommandPath(check.mainCheckout)} instead of a linked worktree`,
        2,
        true,
      );
    default: {
      const exhaustive: never = check;
      return exhaustive;
    }
  }
}
