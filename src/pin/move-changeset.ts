import { withoutRepositoryLocation } from "../../scripts/git-environment.ts";
import { addRepositoryChangeset } from "../template-upgrade/template-upgrade.ts";
import { repositoryGit, requireRepositoryGit } from "./move-branch.ts";

export function pinMoveChangesetOptions(
  repository: string,
  oldCommit: string,
  kernelCommit: string,
  changedPaths?: readonly string[],
) {
  const old7 = oldCommit.slice(0, 7);
  const new7 = kernelCommit.slice(0, 7);
  return {
    repository,
    worktree: repository,
    fileName: `kernel-pin-${new7}.md`,
    summary: `Moved the kernel Pin from ${old7} to ${new7}`,
    env: withoutRepositoryLocation(process.env),
    ...(changedPaths === undefined ? {} : { changedPaths }),
  };
}

export async function stagePinMoveChangeset(
  repository: string,
  oldCommit: string,
  kernelCommit: string,
): Promise<readonly string[]> {
  const changeset = await addRepositoryChangeset(
    pinMoveChangesetOptions(repository, oldCommit, kernelCommit),
  );
  if (changeset === undefined) return [];
  requireRepositoryGit(
    repository,
    ["add", "--", changeset.path],
    `Stage ${changeset.path} in ${repository} with git add, then run bun run pin:move again.`,
  );
  const created = changeset.createdPath;
  return created !== undefined &&
    repositoryGit(repository, ["cat-file", "-e", `HEAD:${created}`]).ok
    ? [changeset.path, created]
    : [changeset.path];
}
