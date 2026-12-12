import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  failedAttempt,
  fallbackLockfileDirs,
  type PinMoveAttempt,
  RepositoryPinRefusal,
  type repositoryGit,
} from "../../../src/pin/move-branch.ts";

function fakeRepositoryGit(
  failingSubcommand?: "commit" | "checkout",
): typeof repositoryGit {
  return (_repository, args) => {
    const subcommand = args[0] === "-c" ? args[2] : args[0];
    if (subcommand === failingSubcommand) {
      return {
        ok: false,
        code: 1,
        stdout: "",
        said: `${subcommand} blocked`,
      };
    }
    if (subcommand === "rev-parse") {
      return { ok: true, code: 0, stdout: "abcdef1\n", said: "" };
    }
    return { ok: true, code: 0, stdout: "", said: "" };
  };
}

function pinMoveAttempt(
  startingRef = "main",
  stoppedBy?: "SIGINT" | "SIGTERM",
): PinMoveAttempt {
  return {
    repository: "/nonexistent-pin-move-branch-test",
    startingRef,
    branch: "pin-move/1234567",
    subject: "chore(kernel): failed Pin move from 0000000 to 1234567",
    edited: ["package.json"],
    kernelPackage: "agent-cli-kernel",
    startingPin: "0".repeat(40),
    regenerate: false,
    active: stoppedBy === undefined ? {} : { stoppedBy },
  };
}

function expectBoundedReason(
  result: Error,
  expectedPrefix: string,
  overflowMarker: string,
): RepositoryPinRefusal {
  expect(result).toBeInstanceOf(RepositoryPinRefusal);
  if (!(result instanceof RepositoryPinRefusal)) {
    throw new Error("Expected RepositoryPinRefusal");
  }
  expect(result.reason).toStartWith(expectedPrefix);
  expect(result.reason).not.toContain(overflowMarker);
  expect(result.message).toStartWith(expectedPrefix);
  expect(result.message).not.toContain(overflowMarker);
  return result;
}

describe("pin-move-branch failedAttempt", () => {
  test("in process: bounds reasons over 600 characters and unrestored detail over 400 characters on each refusal branch", async () => {
    const reasonOverflow = "OVERFLOW_REASON_MARKER";
    const longReason = `${"r".repeat(600)}${reasonOverflow}`;
    const boundedReason = `${"r".repeat(600)}...`;
    const original = new RepositoryPinRefusal(
      "repository_check_failed",
      longReason,
      "Fix the failure check command reports, then run bun run pin:move again.",
    );

    const commitFailed = expectBoundedReason(
      await failedAttempt(
        pinMoveAttempt(),
        original,
        false,
        fakeRepositoryGit("commit"),
      ),
      `${boundedReason} pin move could not commit the failed attempt`,
      reasonOverflow,
    );
    expect(commitFailed.code, commitFailed.message).toBe(
      "repository_check_failed",
    );

    const checkoutFailed = expectBoundedReason(
      await failedAttempt(
        pinMoveAttempt(),
        original,
        false,
        fakeRepositoryGit("checkout"),
      ),
      `${boundedReason} The failed attempt is committed on branch pin-move/1234567-failed-abcdef1, but git checkout main failed`,
      reasonOverflow,
    );
    expect(checkoutFailed.code, checkoutFailed.message).toBe(
      "repository_check_failed",
    );

    const refOverflow = "OVERFLOW_REF_MARKER";
    const longStartingRef = `main-${"s".repeat(420)}${refOverflow}`;
    const expectedUnrestored = `SIGTERM stopped the run before bun install --frozen-lockfile could restore ${longStartingRef}'s packages.`;
    const boundedUnrestored = `${expectedUnrestored.slice(0, 400)}...`;
    const unrestoredRefusal = expectBoundedReason(
      await failedAttempt(
        pinMoveAttempt(longStartingRef, "SIGTERM"),
        original,
        true,
        fakeRepositoryGit(),
      ),
      `${boundedReason} The failed attempt is kept on branch pin-move/1234567-failed-abcdef1 for inspection`,
      reasonOverflow,
    );
    const unrestoredPrefix =
      "its installed packages may still hold the failed attempt's kernel: ";
    const unrestoredIndex = unrestoredRefusal.reason.indexOf(unrestoredPrefix);
    expect(unrestoredIndex).toBeGreaterThan(-1);
    const shownUnrestored = unrestoredRefusal.reason.slice(
      unrestoredIndex + unrestoredPrefix.length,
    );
    expect(shownUnrestored).toBe(boundedUnrestored);
    expect(shownUnrestored).not.toContain(refOverflow);
    expect(unrestoredRefusal.message).toContain(
      `${unrestoredPrefix}${boundedUnrestored}`,
    );

    const keptRefusal = expectBoundedReason(
      await failedAttempt(
        pinMoveAttempt(),
        original,
        false,
        fakeRepositoryGit(),
      ),
      `${boundedReason} The failed attempt is kept on branch pin-move/1234567-failed-abcdef1 for inspection; main is checked out again and was not changed.`,
      reasonOverflow,
    );
    expect(keptRefusal.restored).toBe(true);
  });
});

test("each Pin move fallback lockfile folder holds the template's bun.lock", () => {
  const root = join(import.meta.dir, "../../..");
  expect(fallbackLockfileDirs).toEqual([
    join(root, "generated-repository"),
    root,
  ]);
  for (const dir of fallbackLockfileDirs) {
    expect(existsSync(join(dir, "bun.lock"))).toBe(true);
  }
});
