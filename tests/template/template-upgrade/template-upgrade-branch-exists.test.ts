import { expect, test } from "bun:test";
import { withoutGitLocation } from "../../../src/shared/git-environment.ts";
import { TEMPLATE_UPGRADE_FLOOR } from "../../../src/shared/recipe.ts";
import { main } from "../../../src/template-upgrade/template-upgrade.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import { trialBase } from "../../support/kernel-sibling.ts";
import { streamWrites } from "../../support/stream-writes.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

function makeStampedRepository(baseCommit: string): string {
  const repository = folder("upgrade-repo-");
  initRepository(repository);
  const stamp = {
    name: "demo",
    templateRevision: baseCommit,
    templateDirty: false,
    sourcePacket: "/abs/packet",
  };
  const manifest = {
    name: "demo",
    dependencies: {
      "agent-cli-kernel": `github:nathanvale/agent-cli-kernel#${trialBase}`,
    },
  };
  commitIn(repository, "initial", {
    ".template.json": `${JSON.stringify(stamp, null, 2)}\n`,
    "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
  });
  return repository;
}

function runShell(command: string) {
  const run = Bun.spawnSync(["sh", "-c", command], {
    env: withoutGitLocation(gitEnv),
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: run.exitCode,
    stdout: new TextDecoder().decode(run.stdout),
    stderr: new TextDecoder().decode(run.stderr),
  };
}

test("refuses when the template upgrade branch already exists from another HEAD, and its repair keeps unmerged work", async () => {
  const baseCommit = TEMPLATE_UPGRADE_FLOOR;
  const targetCommit = git(ROOT, "rev-parse", "HEAD");
  const repository = makeStampedRepository(baseCommit);
  const branch = `template-upgrade/${baseCommit.slice(0, 7)}-${targetCommit.slice(0, 7)}`;
  git(repository, "checkout", "--quiet", "-b", branch);
  const unmerged = commitIn(repository, "unmerged work", {
    "unmerged.txt": "only on the branch\n",
  }).sha;
  git(repository, "checkout", "--quiet", "-");
  commitIn(repository, "advance head", { "owner.txt": "moved\n" });
  const stdout = captureStream(process.stdout);
  const stderr = captureStream(process.stderr);

  const exit = await main(
    ["apply", "--repository", repository, "--no-check", "--json"],
    { templateRoot: ROOT, env: gitEnv },
  );

  const repair = `check what the branch holds with git -C ${repository} log HEAD..${branch}; if you need none of it, delete it with git -C ${repository} branch -d ${branch}, then retry`;
  expect({ exit, stdout: stdout() }).toEqual({ exit: 4, stdout: "" });
  expect(JSON.parse(stderr())).toEqual({
    schemaVersion: 1,
    status: "refused",
    error: {
      code: "branch_exists_other_head",
      message: `branch ${branch} already exists from another commit`,
      repair,
      retrySafe: false,
    },
  });
  const logRun = runShell(`git -C ${repository} log HEAD..${branch}`);
  expect(logRun.stdout, logRun.stderr).toContain(unmerged);
  const deleteRun = runShell(`git -C ${repository} branch -d ${branch}`);
  expect(deleteRun.exitCode, `${deleteRun.stderr}${deleteRun.stdout}`).toBe(1);
  expect(git(repository, "rev-parse", branch)).toBe(unmerged);
});
