import { expect, test } from "bun:test";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  commitTemplateUpgradeChanges,
  invokeTemplateUpgradeMain,
  writeScriptedBun,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

test(
  "with origin/main present, the upgrade's bun run check passes the gated path and template-owned path gates on the uncommitted upgrade",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "gated-path-app",
    );
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    const targetCommit = commitTemplateUpgradeChanges(templateClone);
    const { env } = writeScriptedBun(
      folder,
      "scripted-bun-gated-path-",
      `#!/bin/sh
if [ "$1" = "run" ] && [ "$2" = "check" ]; then
  ${JSON.stringify(process.execPath)} scripts/check-gated-paths.ts || exit 1
  exec ${JSON.stringify(process.execPath)} scripts/check-template-owned-paths.ts
fi
exit 0
`,
    );
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const run = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["apply", "--repository", repo, "--to", targetCommit, "--json"],
      {
        templateRoot: templateClone,
        env: { ...env, BASE: undefined, BRANCH_GATES: undefined },
      },
    );
    expect(run.exitCode, `${run.stderr}${run.stdout}`).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      status: "applied",
      steps: [
        { command: "bun install", outcome: "passed" },
        { command: "bun run check", outcome: "passed" },
        { command: "fallow audit", outcome: "skipped" },
      ],
    });
    const branch = `template-upgrade/${baseCommit.slice(0, 7)}-${targetCommit.slice(0, 7)}`;
    expect(
      git(repo, "diff", "--name-only", `HEAD..${branch}`).split("\n"),
    ).toContain(`.changeset/template-upgrade-${targetCommit.slice(0, 7)}.md`);
  },
  processWatchdog(4),
);
