import { join } from "node:path";
import { CliError } from "../shared/cli-error.ts";
import { writeTemplateUpgradeCommitMessage } from "./commit-message.ts";
import {
  formatCommandPath,
  gitCommitIdentityArgs,
  lstatIfPresent,
  type ProcessEnvMap,
  runGitText,
} from "./git.ts";
import {
  readWorktreePaths,
  WORKTREE_TIMEOUT_MS,
  assertNoSymlinkAncestors,
} from "./worktree.ts";

async function partitionChangedPaths(
  worktree: string,
  changedPaths: readonly string[],
): Promise<{
  readonly presentPaths: readonly string[];
  readonly deletedPaths: readonly string[];
}> {
  const presentPaths: string[] = [];
  const deletedPaths: string[] = [];
  for (const relativePath of changedPaths) {
    await assertNoSymlinkAncestors(worktree, relativePath);
    const entry = await lstatIfPresent(join(worktree, relativePath));
    if (entry === undefined) {
      deletedPaths.push(relativePath);
    } else {
      presentPaths.push(relativePath);
    }
  }
  return { presentPaths, deletedPaths };
}

// Platform: an upgrade's paths and its changeset message grow with the
// template, and a spawn refuses arguments past the system limit (E2BIG), so
// git reads both on stdin.
const pathsOnStdin = ["--pathspec-from-file=-", "--pathspec-file-nul"];

function nulTerminated(paths: readonly string[]): string {
  return paths.map((path) => `${path}\0`).join("");
}

// Platform: git rm matches every pathspec against every index entry, so its
// time grows with the square of the paths (over 10 s for 10,000), while
// update-index removes each path by name.
function stageWorktreePaths(
  worktree: string,
  presentPaths: readonly string[],
  deletedPaths: readonly string[],
  env: ProcessEnvMap,
): void {
  const quotedWorktree = formatCommandPath(worktree);
  if (presentPaths.length > 0) {
    runGitText(
      worktree,
      ["--literal-pathspecs", "add", ...pathsOnStdin],
      {
        code: "worktree_stage_failed",
        message: `cannot stage upgraded files in ${worktree}`,
        repair: `inspect ${quotedWorktree} with git status, then rerun`,
      },
      { env, stdin: nulTerminated(presentPaths) },
    );
  }
  if (deletedPaths.length > 0) {
    runGitText(
      worktree,
      ["update-index", "--force-remove", "-z", "--stdin"],
      {
        code: "worktree_stage_failed",
        message: `cannot stage deleted files in ${worktree}`,
        repair: `inspect ${quotedWorktree} with git status, then rerun`,
      },
      { env, stdin: nulTerminated(deletedPaths) },
    );
  }
}

export async function stageAndCommitWorktree(options: {
  readonly worktree: string;
  readonly message: string;
  readonly env: ProcessEnvMap;
  readonly noVerify?: boolean;
  readonly commitRepair?: () => Promise<string>;
}): Promise<string> {
  const { worktree, message, env, noVerify = false } = options;
  const quotedWorktree = formatCommandPath(worktree);
  const changedPaths = readWorktreePaths(worktree, env);
  const { presentPaths, deletedPaths } = await partitionChangedPaths(
    worktree,
    changedPaths,
  );
  stageWorktreePaths(worktree, presentPaths, deletedPaths, env);
  const commitArgs = [
    ...gitCommitIdentityArgs(worktree, env),
    ...(noVerify ? ["-c", "core.hooksPath=/dev/null"] : []),
    "commit",
    "--quiet",
    ...(noVerify ? ["--no-verify"] : []),
    ...(changedPaths.length === 0 ? ["--allow-empty"] : []),
    "--file=-",
  ];
  try {
    runGitText(
      worktree,
      commitArgs,
      {
        code: "worktree_commit_failed",
        message: `cannot commit upgraded tree in ${worktree}`,
        repair: `inspect ${quotedWorktree} with git status, then rerun`,
      },
      { env, timeoutMilliseconds: WORKTREE_TIMEOUT_MS, stdin: message },
    );
  } catch (error) {
    if (options.commitRepair === undefined || !(error instanceof CliError))
      throw error;
    throw new CliError(
      error.code,
      error.message,
      await options.commitRepair(),
      error.exitCode,
      error.retrySafe,
      { cause: error },
    );
  }
  return runGitText(
    worktree,
    ["rev-parse", "HEAD"],
    {
      code: "worktree_commit_failed",
      message: `cannot read committed HEAD in ${worktree}`,
      repair: `inspect ${quotedWorktree} with git rev-parse HEAD`,
    },
    { env, access: "read" },
  );
}

const COMMIT_HOOK_REFUSAL_DOCS =
  "https://github.com/nathanvale/agent-repo-template/blob/main/docs/template-upgrade.md#when-a-commit-hook-refuses-the-upgrade-commit";

export async function commitTemplateUpgradeWorktree(options: {
  readonly worktree: string;
  readonly message: string;
  readonly addedFallowIgnorePatterns: readonly string[];
  readonly env: ProcessEnvMap;
}): Promise<string> {
  const { worktree, message, addedFallowIgnorePatterns, env } = options;
  const commitEnv: ProcessEnvMap =
    addedFallowIgnorePatterns.length > 0
      ? {
          ...env,
          TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS: JSON.stringify(
            addedFallowIgnorePatterns,
          ),
        }
      : env;
  return stageAndCommitWorktree({
    worktree,
    message,
    env: commitEnv,
    commitRepair: async () => {
      const { commitCommand } = await writeTemplateUpgradeCommitMessage({
        worktree,
        message,
        addedFallowIgnorePatterns,
        recordedHitsRefresh: false,
        env,
      });
      return `fix what the error names in ${formatCommandPath(worktree)} (its hooks run with node_modules installed) and stage the fix with git add, then commit there with ${commitCommand} and rerun the same upgrade apply command, which creates the branch from that commit. See ${COMMIT_HOOK_REFUSAL_DOCS}`;
    },
  });
}
