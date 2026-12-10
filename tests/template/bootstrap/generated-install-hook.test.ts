import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  runCommand,
  runIn,
  stageGeneratedRepository,
} from "../../support/bootstrap-cli-fixture.ts";
import { git, gitEnv, inherited } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

const executable = (path: string) => statSync(path).mode & 0o111;

test(
  "a bootstrapped repository points Git at its executable install hooks, and git worktree add installs the new worktree's dependencies",
  async () => {
    const destination = join(temporaryRoot(), "repo");
    requireSuccess(
      await invoke(
        "--destination",
        destination,
        "--source-packet",
        "https://example.test/source",
        "--json",
      ),
      "bootstrap install hook repository",
    );
    stageGeneratedRepository(destination);
    git(destination, "commit", "--no-verify", "--quiet", "-m", "base");
    requireSuccess(
      await runIn(destination, ["run", "prepare"], gitEnv),
      "run the generated prepare script",
    );
    expect(git(destination, "config", "--get", "core.hooksPath")).toBe(
      ".githooks",
    );
    expect(
      ["pre-commit", "post-checkout", "post-merge"].map((hook) => [
        hook,
        executable(join(destination, ".githooks", hook)),
      ]),
    ).toEqual([
      ["pre-commit", 0o111],
      ["post-checkout", 0o111],
      ["post-merge", 0o111],
    ]);

    const worktree = join(dirname(destination), "worktree");
    const added = await runCommand(
      destination,
      ["git", "worktree", "add", "--quiet", "--detach", worktree],
      { ...inherited(), ...gitEnv },
    );
    requireSuccess(added, "git worktree add with the install hooks on");
    expect(added.stderr).not.toContain("post-checkout:");
    expect(executable(join(worktree, "node_modules/.bin/fallow"))).toBe(0o111);
  },
  processWatchdog(4),
);
