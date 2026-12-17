import { expect, test } from "bun:test";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { branchGit, gitPathList } from "../../../scripts/branch-changes.ts";
import { gitEnvironment } from "../../../scripts/git-environment.ts";
import {
  decodeStrict,
  encodeStrict,
  type RootedTextRefusal,
  type RootedTextResult,
  readRootedText,
  type StrictDecodeResult,
  type StrictEncodeResult,
} from "../../../scripts/strict-text.ts";
import { parseJsonValue } from "../../../generated-repository/scripts/recorded-hits-json.ts";
import { CliError, decodeUtf8Strict } from "../../../src/shared/cli-error.ts";
import { testFolder } from "../../support/test-folder.ts";

test("decodeStrict decodes valid UTF-8, returns not-utf8 with TypeError cause on invalid bytes, and keeps BOM", () => {
  expect(decodeStrict(new Uint8Array([0x68, 0x69]))).toEqual({
    kind: "ok",
    text: "hi",
  });

  const invalid: StrictDecodeResult = decodeStrict(
    new Uint8Array([0x61, 0xff, 0x62]),
  );
  expect(invalid.kind).toBe("not-utf8");
  if (invalid.kind === "not-utf8") {
    expect(invalid.cause).toBeInstanceOf(TypeError);
  }

  const withBom = decodeStrict(new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]));
  expect(withBom).toEqual({ kind: "ok", text: "\uFEFF{}" });
});

test("BOM consequence is pinned: JSON.parse rejects U+FEFF, Bun.JSONC.parse accepts it, and parseJsonValue names the byte-order mark", () => {
  const decoded = decodeStrict(new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]));
  expect(decoded.kind).toBe("ok");
  if (decoded.kind !== "ok") return;

  expect(() => {
    JSON.parse(decoded.text);
  }).toThrow("Unrecognized token");
  expect(Bun.JSONC.parse(decoded.text)).toEqual({});

  const parsed = parseJsonValue(decoded.text);
  expect(parsed.kind).toBe("invalid");
  if (parsed.kind === "invalid") {
    expect(parsed.detail).toContain("byte-order mark");
  }
});

test("encodeStrict encodes well-formed strings and refuses lone surrogates", () => {
  const ok: StrictEncodeResult = encodeStrict("hello");
  expect(ok.kind).toBe("ok");
  if (ok.kind === "ok") {
    expect([...ok.bytes]).toEqual([0x68, 0x65, 0x6c, 0x6c, 0x6f]);
  }

  expect(encodeStrict("bad\uD800text")).toEqual({ kind: "not-well-formed" });
  expect(encodeStrict("bad\uDC00text")).toEqual({ kind: "not-well-formed" });
});

test("readRootedText returns read on valid UTF-8, missing on absent file, and refused(not-utf8) on invalid bytes", () => {
  const root = testFolder("strict-text-");
  try {
    writeFileSync(join(root, "valid.txt"), "hello\n");
    writeFileSync(
      join(root, "invalid.bin"),
      new Uint8Array([0x61, 0xff, 0x62]),
    );

    const valid: RootedTextResult = readRootedText(root, "valid.txt", 1024);
    expect(valid.kind).toBe("read");
    if (valid.kind === "read") {
      expect(valid.text).toBe("hello\n");
    }

    expect(readRootedText(root, "absent.txt", 1024)).toEqual({
      kind: "missing",
    });

    const invalid = readRootedText(root, "invalid.bin", 1024);
    expect(invalid.kind).toBe("refused");
    if (invalid.kind === "refused") {
      const refusal: RootedTextRefusal = invalid;
      expect(refusal.reason).toBe("not-utf8");
      if (refusal.reason === "not-utf8") {
        expect(refusal.cause).toBeInstanceOf(TypeError);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("readRootedText rethrows EACCES on an unreadable file instead of folding it into refused", () => {
  if (process.getuid?.() === 0) return;
  const root = testFolder("strict-text-eacces-");
  const target = join(root, "locked.txt");
  writeFileSync(target, "secret\n");
  chmodSync(target, 0o000);
  try {
    expect(() => readRootedText(root, "locked.txt", 1024)).toThrow(
      /EACCES|permission/i,
    );
  } finally {
    chmodSync(target, 0o600);
    rmSync(root, { recursive: true, force: true });
  }
});

test("decodeUtf8Strict throws CliError with TypeError cause on invalid bytes", () => {
  let caught: unknown;
  try {
    decodeUtf8Strict(new Uint8Array([0x61, 0xff, 0x62]), "fixture.txt");
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(CliError);
  if (caught instanceof CliError) {
    expect(caught.code, caught.message).toBe("invalid_utf8");
    expect(caught.cause).toBeInstanceOf(TypeError);
  }
});

test("gitPathList preserves a leading space and a newline in Git filenames", () => {
  const root = testFolder("git-path-list-");
  const env = {
    ...gitEnvironment(process.env),
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const runGit = (...args: readonly string[]) => {
    const run = Bun.spawnSync(["git", ...args], {
      cwd: root,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 5_000,
    });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
  };
  try {
    runGit("init");
    const leadingSpace = " leading-space.txt";
    const withNewline = "with\nnewline.txt";
    writeFileSync(join(root, leadingSpace), "one\n");
    writeFileSync(join(root, withNewline), "two\n");
    runGit("add", "--", leadingSpace, withNewline);
    runGit("commit", "-m", "add tricky filenames");

    const git = branchGit({
      root,
      base: "HEAD",
      rerun: "test",
      env,
    });
    const paths = gitPathList(git, ["ls-files"]);
    expect(paths).toContain(leadingSpace);
    expect(paths).toContain(withNewline);
    expect(paths).toHaveLength(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("gitPathList injects -z before -- even when -z appears as a pathspec after --", () => {
  const seen: string[][] = [];
  const fakeGit = (...args: readonly string[]): string => {
    seen.push([...args]);
    return "-z\0";
  };
  expect(gitPathList(fakeGit, ["ls-files", "--", "-z"])).toEqual(["-z"]);
  expect(seen).toEqual([["ls-files", "-z", "--", "-z"]]);
});
