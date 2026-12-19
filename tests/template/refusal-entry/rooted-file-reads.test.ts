import { describe, expect, test } from "bun:test";
import { linkSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readRootedText } from "../../../scripts/strict-text.ts";
import { boundedWait } from "../../support/bounded-wait.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git, initRepository } from "../../support/git-fixture.ts";

const folder = ownedFolders();

describe("readRootedText fixture cases", () => {
  test("refuses a symbolic link, a named pipe without blocking, a hard link, and returns missing for an absent file", async () => {
    const root = folder("rooted-reader-");
    const target = join(root, "real.txt");
    writeFileSync(target, "hello\n");

    const symPath = join(root, "link.txt");
    symlinkSync(target, symPath);

    const fifoPath = join(root, "pipe.fifo");
    const mkfifo = Bun.spawnSync(["mkfifo", fifoPath], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5_000,
    });
    expect(mkfifo.exitCode, mkfifo.stderr.toString()).toBe(0);

    const hardPath = join(root, "hard.txt");
    linkSync(target, hardPath);

    const symResult = await boundedWait(
      [Promise.resolve().then(() => readRootedText(root, "link.txt", 4_096))],
      { limitMilliseconds: 5_000, what: "readRootedText on symbolic link" },
    );
    expect(symResult.kind).toBe("refused");
    if (symResult.kind === "refused") {
      expect(symResult.reason).toBe("symbolic-link");
    }

    const fifoResult = await boundedWait(
      [Promise.resolve().then(() => readRootedText(root, "pipe.fifo", 4_096))],
      { limitMilliseconds: 5_000, what: "readRootedText on named pipe" },
    );
    expect(fifoResult.kind).toBe("refused");
    if (fifoResult.kind === "refused") {
      expect(fifoResult.reason).toBe("not-regular");
    }

    const missingResult = await boundedWait(
      [Promise.resolve().then(() => readRootedText(root, "absent.txt", 4_096))],
      { limitMilliseconds: 5_000, what: "readRootedText on missing file" },
    );
    expect(missingResult).toEqual({ kind: "missing" });

    const hardResult = await boundedWait(
      [Promise.resolve().then(() => readRootedText(root, "hard.txt", 4_096))],
      { limitMilliseconds: 5_000, what: "readRootedText on hard link" },
    );
    expect(hardResult.kind).toBe("refused");
    if (hardResult.kind === "refused") {
      expect(hardResult.reason).toBe("hard-link");
    }
  });

  test("refuses a tracked symbolic link and a linked folder in a git repository", async () => {
    const root = folder("rooted-tracked-symlink-");
    initRepository(root);
    mkdirSync(join(root, ".agents/skills/demo"), { recursive: true });
    writeFileSync(join(root, ".agents/skills/demo/SKILL.md"), "# demo\n");
    mkdirSync(join(root, ".claude/skills"), { recursive: true });
    symlinkSync("../../.agents/skills/demo", join(root, ".claude/skills/demo"));
    symlinkSync("SKILL.md", join(root, ".agents/skills/demo/link.md"));
    git(root, "add", ".agents", ".claude");
    git(root, "commit", "-m", "chore: track symlinks");

    const trackedLink = await boundedWait(
      [
        Promise.resolve().then(() =>
          readRootedText(root, ".agents/skills/demo/link.md", 4_096),
        ),
      ],
      {
        limitMilliseconds: 5_000,
        what: "readRootedText on tracked symbolic link",
      },
    );
    expect(trackedLink.kind).toBe("refused");
    if (trackedLink.kind === "refused") {
      expect(trackedLink.reason).toBe("symbolic-link");
    }

    const linkedFolder = await boundedWait(
      [
        Promise.resolve().then(() =>
          readRootedText(root, ".claude/skills/demo/SKILL.md", 4_096),
        ),
      ],
      {
        limitMilliseconds: 5_000,
        what: "readRootedText through tracked linked folder",
      },
    );
    expect(linkedFolder.kind).toBe("refused");
    if (linkedFolder.kind === "refused") {
      expect(linkedFolder.reason).toBe("linked-folder");
    }
  });
});
