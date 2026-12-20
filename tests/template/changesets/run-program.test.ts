import { expect, test } from "bun:test";
import type { ProgramsCapability } from "agent-cli-kernel";
import { runProgram } from "../../../src/shared/programs.ts";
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
