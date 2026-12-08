import { expect, test } from "bun:test";
import {
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  attemptsFile,
  blockedAttemptLimit,
  blockedAttemptsConfirmed,
  blockedAttemptsSoFar,
  writeBlockedAttempts,
} from "../../../src/stop-hook/stop-hook.ts";
import { testFolder } from "../../support/test-folder.ts";

function withFolder(run: (folder: string) => Promise<void> | void) {
  return async () => {
    const folder = testFolder("stop-hook-attempts-");
    try {
      await run(folder);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };
}

test("the limit is three blocked stops", () => {
  expect(blockedAttemptLimit).toBe(3);
});

test("each checkout has its own file, under the state folder", () => {
  const first = attemptsFile("/state", "/a");
  const second = attemptsFile("/state", "/b");
  expect(first).toStartWith(join("/state", "stop-hook"));
  expect(first).not.toBe(second);
  expect(attemptsFile("/state", "/a")).toBe(first);
});

test(
  "a written count reads back, and a missing, corrupt or non-count file reads as 0",
  withFolder(async (folder) => {
    const file = attemptsFile(folder, "/a");
    expect(blockedAttemptsSoFar(file)).toBe(0);
    await writeBlockedAttempts(file, "/a", 2);
    expect(blockedAttemptsSoFar(file)).toBe(2);
    expect(await blockedAttemptsConfirmed(file, "/a", 2)).toBe(true);
    expect(await blockedAttemptsConfirmed(file, "/a", 1)).toBe(false);
    for (const text of [
      "not json",
      '{"blockedAttempts":-1}',
      '{"blockedAttempts":"2"}',
      "null",
    ]) {
      writeFileSync(file, text);
      expect(blockedAttemptsSoFar(file)).toBe(0);
    }
  }),
);

test(
  "replacing an existing count writes a new file atomically and leaves no temp file behind",
  withFolder(async (folder) => {
    const file = attemptsFile(folder, "/a");
    await writeBlockedAttempts(file, "/a", 1);
    const beforeInode = statSync(file).ino;
    await writeBlockedAttempts(file, "/a", 2);
    const afterInode = statSync(file).ino;
    expect(afterInode).not.toBe(beforeInode);
    expect(blockedAttemptsSoFar(file)).toBe(2);
    expect(readdirSync(join(folder, "stop-hook"))).toEqual([
      file.slice(file.lastIndexOf("/") + 1),
    ]);
  }),
);

test(
  "a file that cannot be written is an error, not a silent zero, and leaves no temp file behind",
  withFolder(async (folder) => {
    mkdirSync(join(folder, "stop-hook"), { recursive: true });
    const file = attemptsFile(folder, "/a");
    mkdirSync(file);
    let caught: unknown;
    try {
      await writeBlockedAttempts(file, "/a", 1);
    } catch (error) {
      caught = error;
    }
    expect(String(caught)).toContain("EISDIR");
    expect(readdirSync(join(folder, "stop-hook"))).toEqual([
      file.slice(file.lastIndexOf("/") + 1),
    ]);
  }),
);
