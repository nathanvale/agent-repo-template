import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import type { ProgramsCapability } from "agent-cli-kernel";
import { executeChangesetsGate } from "../../../src/changesets/changesets.ts";
import { runReleaseAgeWaitCheck } from "../../../src/release-age-wait/release-age-wait.ts";
import { runProgram } from "../../../src/shared/programs.ts";
import { commitIn, initRepository } from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { parsedPath } from "../../support/parsed-path.ts";

const notStarted: ProgramsCapability = {
  inspect: () =>
    Promise.resolve({
      kind: "not-started",
      program: "git",
      code: "ENOENT",
      message: "git was not found",
    }),
  supplied: () => Promise.reject(new Error("not used by runProgram")),
  domain: () => {
    throw new Error("not used by runProgram");
  },
};

test("a program that cannot start is a failed run naming its cause and a repair, never an empty listing", async () => {
  const run = await runProgram(
    notStarted,
    parsedPath("git"),
    ["diff", "--name-only"],
    5_000,
  );
  expect(run).toEqual({
    ok: false,
    detail: "git could not start (ENOENT): git was not found",
    repair: "check that git is installed and runnable, then run it again.",
  });
});

const startRepair =
  "check that git is installed and runnable, then run it again.";

test("the changesets gate keeps the repair of a git that cannot start, not the not-a-repository repair", async () => {
  const env = Bun.which("env") ?? "env";
  const outcome = await executeChangesetsGate(notStarted, parsedPath, {
    "--root": ".",
    "--base": "origin/main",
  });
  expect(outcome).toMatchObject({
    ok: false,
    causeCode: "DOMAIN_CHANGESETS_GIT_FAILED",
    message: `${env} could not start (ENOENT): git was not found. Repair: check that ${env} is installed and runnable, then run it again.`,
  });
});

test("the release age wait keeps the repair of a git that cannot start, not the not-a-repository repair", async () => {
  const repo = testFolder("release-age-wait-not-started-");
  try {
    initRepository(repo);
    commitIn(repo, "base", {
      "bunfig.toml": 'env = false\n\n[install]\nminimumReleaseAge = "3d"\n',
    });
    const outcome = await runReleaseAgeWaitCheck({
      git: (args) => runProgram(notStarted, parsedPath("git"), args, 5_000),
      root: repo,
      base: "HEAD",
      environment: { RELEASE_AGE_WAIT_NOW: "2026-12-10T00:00:00.000Z" },
    });
    expect(outcome).toMatchObject({
      kind: "refused",
      cause: "DOMAIN_RELEASE_AGE_WAIT_GIT_FAILED",
    });
    expect(
      outcome.kind === "refused" ? outcome.message : outcome.kind,
    ).toEndWith(startRepair);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
