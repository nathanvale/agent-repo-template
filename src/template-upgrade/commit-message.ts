import { writeFile } from "node:fs/promises";
import {
  formatCommandPath,
  gitCommitIdentityArgs,
  type ProcessEnvMap,
  runGitText,
} from "./git.ts";
import { RECORDED_HITS_SCRIPT } from "../shared/recipe.ts";
import type { TemplateUpgradeApplyReportOptions } from "./report.ts";

const COMMIT_MESSAGE_GIT_PATH = "template-upgrade-commit-message";
const FALLOW_IGNORE_PATTERNS_ENV = "TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS";

const RECORDED_HITS_COMMAND = `bun install && bun run ${RECORDED_HITS_SCRIPT}`;

// Platform: Git runs the commit hook before it reads the message, so the
// command hands the skip list to the staged Fallow gate as apply's commit does.
export function templateUpgradeCommitCommand(
  worktree: string,
  messageFile: string,
  addedFallowIgnorePatterns: readonly string[],
  identityArgs: readonly string[] = [],
): string {
  const identity = identityArgs.map((arg) => `${formatCommandPath(arg)} `);
  const allowance =
    addedFallowIgnorePatterns.length === 0
      ? ""
      : `${FALLOW_IGNORE_PATTERNS_ENV}=${formatCommandPath(JSON.stringify(addedFallowIgnorePatterns))} `;
  return `${allowance}git -C ${formatCommandPath(worktree)} ${identity.join("")}commit -F ${formatCommandPath(messageFile)}`;
}

// Platform: an untracked file in the worktree would be staged by apply's own
// commit and would stop apply from finishing a commit made by hand, so the
// message lives in the worktree's Git folder, beside apply's other marks.
export async function writeTemplateUpgradeCommitMessage(options: {
  readonly worktree: string;
  readonly message: string;
  readonly addedFallowIgnorePatterns: readonly string[];
  readonly recordedHitsRefresh: boolean;
  readonly env: ProcessEnvMap;
}): Promise<
  Required<
    Pick<
      TemplateUpgradeApplyReportOptions,
      "commitMessageFile" | "commitCommand"
    >
  > &
    Pick<TemplateUpgradeApplyReportOptions, "recordedHitsCommand">
> {
  const { worktree, message, addedFallowIgnorePatterns, env } = options;
  const commitMessageFile = runGitText(
    worktree,
    [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      COMMIT_MESSAGE_GIT_PATH,
    ],
    {
      code: "worktree_git_path_failed",
      message: `cannot locate the commit message file for ${worktree}`,
      repair: `inspect ${formatCommandPath(worktree)} with git rev-parse --git-dir, then rerun`,
    },
    { env, access: "read" },
  );
  await writeFile(commitMessageFile, `${message}\n`);
  return {
    commitMessageFile,
    commitCommand: templateUpgradeCommitCommand(
      worktree,
      commitMessageFile,
      addedFallowIgnorePatterns,
      gitCommitIdentityArgs(worktree, env),
    ),
    ...(options.recordedHitsRefresh
      ? { recordedHitsCommand: RECORDED_HITS_COMMAND }
      : {}),
  };
}
