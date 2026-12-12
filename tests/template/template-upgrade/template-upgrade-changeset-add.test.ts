import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  addRepositoryChangeset,
  writeRepositoryChangeset,
} from "../../../src/template-upgrade/template-upgrade.ts";
import { createWorkspaceRepository } from "../../support/changeset-workspace-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { gitEnv } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { writeScriptedBun } from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const env = { ...process.env, ...gitEnv };
const fileName = "template-upgrade-1234567.md";
const summary = "Upgraded template 7654321 to 1234567";

async function refusal(written: Promise<unknown>): Promise<unknown> {
  try {
    await written;
  } catch (error) {
    return error;
  }
  return undefined;
}

const changesetCases: readonly (readonly string[])[] = [
  ["package.json"],
  ["packages/demo/src/index.ts"],
  ["packages/demo/src/index.ts", "tools/kit/package.json"],
  ["tools/kit/src/index.ts", "packages/demo/package.json"],
];

test(
  "for each package set the upgrade's changeset file is byte for byte the file changeset add writes",
  async () => {
    const written: string[] = [];
    const added: string[] = [];
    for (const changedPaths of changesetCases) {
      const direct = createWorkspaceRepository(folder);
      const cli = createWorkspaceRepository(folder);
      await writeRepositoryChangeset({
        repository: direct,
        worktree: direct,
        fileName,
        summary,
        env,
        changedPaths,
      });
      await addRepositoryChangeset({
        repository: cli,
        worktree: cli,
        fileName,
        summary,
        env,
        changedPaths,
      });
      written.push(
        readFileSync(
          join(direct, ".changeset/template-upgrade-1234567.md"),
          "utf8",
        ),
      );
      added.push(
        readFileSync(
          join(cli, ".changeset/template-upgrade-1234567.md"),
          "utf8",
        ),
      );
    }
    expect(written).toHaveLength(changesetCases.length);
    expect(written).toEqual(added);
  },
  processWatchdog(6),
);

function scriptedCliEnv(prefix: string, body: string) {
  return writeScriptedBun(
    folder,
    prefix,
    `#!/bin/sh\necho "$*" >> __LEDGER__\n${body}`,
  ).env;
}

function addWithScriptedCli(repo: string, cliEnv: typeof env) {
  return addRepositoryChangeset({
    repository: repo,
    worktree: repo,
    fileName,
    summary,
    env: cliEnv,
    changedPaths: ["packages/demo/src/index.ts"],
  });
}

test(
  "the changeset add writer Pin move uses refuses when changeset add fails, with a plain bun install repair, or creates other than one file",
  async () => {
    const failing = createWorkspaceRepository(folder);
    const failed = await refusal(
      addWithScriptedCli(
        failing,
        scriptedCliEnv(
          "changeset-fail-bun-",
          'echo "error: Script not found \\"changeset\\"" >&2\nexit 1\n',
        ),
      ),
    );
    expect(failed).toMatchObject({ code: "changeset_add_failed" });
    const failedRefusal = failed as { message: string; repair: string };
    expect(failedRefusal.message).toContain('Script not found "changeset"');
    expect(failedRefusal.repair).toContain(`run bun install in ${failing}`);
    expect(failedRefusal.repair).not.toContain("--frozen-lockfile");
    expect(failedRefusal.repair).toContain("changeset add --patch demo");

    const zero = createWorkspaceRepository(folder);
    expect(
      await refusal(
        addWithScriptedCli(
          zero,
          scriptedCliEnv("changeset-zero-bun-", "exit 0\n"),
        ),
      ),
    ).toMatchObject({
      code: "changeset_add_unexpected_files",
      message:
        "expected changeset add to create 1 file under .changeset/, found 0",
    });

    const two = createWorkspaceRepository(folder);
    expect(
      await refusal(
        addWithScriptedCli(
          two,
          scriptedCliEnv(
            "changeset-two-bun-",
            "printf -- '---\\n---\\n\\nOne\\n' > .changeset/one-file.md\nprintf -- '---\\n---\\n\\nTwo\\n' > .changeset/two-file.md\nexit 0\n",
          ),
        ),
      ),
    ).toMatchObject({
      code: "changeset_add_unexpected_files",
      message:
        "expected changeset add to create 1 file under .changeset/, found 2 (one-file.md, two-file.md)",
    });
  },
  processWatchdog(2),
);
