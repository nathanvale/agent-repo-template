import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, writeExecutable } from "../../support/fixture-files.ts";
import {
  commit,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import { spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();
const hook = join(ROOT, ".githooks/pre-push");

function pushedBranch(replayExit: number) {
  const root = join(folder("touched-fault-gate-"), "repo");
  initRepository(root);
  commit(root, "start", { "README.md": "start\n" });
  const forked = git(root, "rev-parse", "HEAD");
  git(root, "update-ref", "refs/remotes/origin/main", forked);
  git(root, "checkout", "--quiet", "-b", "work");
  commit(root, "first push", { "src/limit.ts": "export const limit = 1;\n" });
  const pushed = git(root, "rev-parse", "HEAD");
  commit(root, "second push", { "notes.md": "notes\n" });
  const head = git(root, "rev-parse", "HEAD");
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  writeExecutable(join(root, "node_modules/.bin"), "fallow", "exit 0");
  const tools = folder("touched-fault-gate-tools-");
  const calls = join(tools, "calls");
  writeExecutable(
    tools,
    "bun",
    `printf '%s\\n' "$*" >> '${calls}'\nexit ${replayExit}`,
  );
  return { root, forked, pushed, head, tools, calls };
}

function prePush(branch: ReturnType<typeof pushedBranch>) {
  const line = `refs/heads/work ${branch.head} refs/heads/work ${branch.pushed}`;
  return spawnBounded(
    ["sh", "-c", 'printf "%s\\n" "$1" | sh "$2" origin url', "sh", line, hook],
    {
      cwd: branch.root,
      env: {
        ...process.env,
        ...gitEnv,
        PATH: `${branch.tools}:${process.env.PATH ?? ""}`,
      },
    },
  );
}

describe("the pre-push touched fault gate", () => {
  test("replays the faults touched since the branch left origin/main, not since the last push", async () => {
    const branch = pushedBranch(0);
    const run = await prePush(branch);
    expect({
      exit: run.exit,
      calls: readFileSync(branch.calls, "utf8"),
    }).toEqual({
      exit: 0,
      calls: `run fault-replay --changed-since ${branch.forked}\n`,
    });
  });

  test("refuses the push when the replay fails, naming the command that passes once repaired", async () => {
    const branch = pushedBranch(1);
    const run = await prePush(branch);
    expect({ exit: run.exit, stderr: run.stderr }).toEqual({
      exit: 1,
      stderr: `pre-push: a planted fault that this branch could break is not caught (above). Repair: follow its Repair line, commit, and push again. Done when bun run fault-replay --changed-since ${branch.forked} passes.\n`,
    });
  });

  test("check:branch replays the faults touched since the branch left BASE, origin/main unless set, before a push", () => {
    const manifest: unknown = JSON.parse(
      readFileSync(join(ROOT, "package.json"), "utf8"),
    );
    const scripts: unknown = Reflect.get(Object(manifest), "scripts");
    expect(Reflect.get(Object(scripts), "check:branch")).toBe(
      'bun src/cli.ts fault-replay run --changed-since "${BASE:-origin/main}" && bun run check:in-process-functions',
    );
  });
});
