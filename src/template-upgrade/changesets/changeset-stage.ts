import { type ProcessEnvMap, runGitText } from "../git.ts";
import type { TemplateUpgradeInputs } from "../inputs.ts";
import {
  type TemplateUpgradeChangesetPlan,
  writeTemplateUpgradeChangeset,
} from "./changeset-write.ts";

export interface UpgradeChangesetSession {
  readonly inputs: TemplateUpgradeInputs;
  readonly targetWorktree: string;
  readonly env: ProcessEnvMap;
}

export async function writeUpgradeChangeset(
  session: UpgradeChangesetSession,
): Promise<TemplateUpgradeChangesetPlan | undefined> {
  const { inputs, targetWorktree, env } = session;
  return await writeTemplateUpgradeChangeset({
    repository: inputs.repository,
    worktree: targetWorktree,
    baseCommit: inputs.baseCommit,
    targetCommit: inputs.targetCommit,
    env,
  });
}

export async function stageTemplateUpgradeChangesetBeforeCheck(
  session: UpgradeChangesetSession,
): Promise<void> {
  const plan = await writeUpgradeChangeset(session);
  if (plan === undefined) return;
  runGitText(
    session.targetWorktree,
    ["add", "--", plan.path],
    {
      code: "changeset_stage_failed",
      message: `cannot stage ${plan.path} in ${session.targetWorktree}`,
      repair: `inspect ${session.targetWorktree} with git status, then rerun`,
    },
    { env: session.env },
  );
}
