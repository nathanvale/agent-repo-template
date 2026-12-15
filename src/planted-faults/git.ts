import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitEnvironment } from "../../scripts/git-environment.ts";
import { quoted, type Source } from "./patch.ts";

const gitMilliseconds = 4_000;
const snapshotAuthor = {
  GIT_AUTHOR_NAME: "fault-replay",
  GIT_AUTHOR_EMAIL: "fault-replay@localhost",
  GIT_COMMITTER_NAME: "fault-replay",
  GIT_COMMITTER_EMAIL: "fault-replay@localhost",
};

export function git(
  root: string,
  args: readonly string[],
  extra: Readonly<Record<string, string>> = {},
  input?: Uint8Array,
) {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: { ...gitEnvironment(process.env), ...extra },
    stdin: input ?? "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
    timeout: gitMilliseconds,
    killSignal: "SIGKILL",
  });
  if (result.exitedDueToTimeout)
    throw new Error(
      `git ${args.join(" ")} did not finish within ${gitMilliseconds / 1000} s. Repair: run it by hand in ${root} to see where it waits, then run this command again.`,
    );
  return {
    ok: result.exitCode === 0,
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    bytes: result.stdout,
    stderr: result.stderr.toString(),
  };
}

export function gitOrThrow(
  root: string,
  args: readonly string[],
  extra?: Readonly<Record<string, string>>,
): string {
  const result = git(root, args, extra);
  if (!result.ok)
    throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout;
}

export function commitWorkingTreeInScratchIndex(root: string): string {
  const folder = mkdtempSync(join(tmpdir(), "fault-replay-index-"));
  try {
    const env = { GIT_INDEX_FILE: join(folder, "index") };
    gitOrThrow(root, ["read-tree", "HEAD"], env);
    gitOrThrow(root, ["add", "--all"], env);
    const tree = gitOrThrow(root, ["write-tree"], env).trim();
    if (tree === gitOrThrow(root, ["rev-parse", "HEAD^{tree}"]).trim())
      return gitOrThrow(root, ["rev-parse", "HEAD"]).trim();
    return gitOrThrow(
      root,
      ["commit-tree", tree, "-p", "HEAD", "-m", "fault-replay: working tree"],
      snapshotAuthor,
    ).trim();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export function sourceAt(root: string, base: string): Source {
  return {
    read: (path) => {
      const shown = git(root, ["cat-file", "blob", `${base}:${path}`]);
      return shown.ok ? shown.stdout : undefined;
    },
    holding: (line) => {
      const found = git(root, ["grep", "-l", "-z", "-F", "-e", line, base]);
      if (found.exitCode === 1) return [];
      if (!found.ok)
        throw new Error(
          `git grep -l -F -e ${quoted(line)} ${base} failed: ${found.stderr.trim()}. Repair: run it by hand in ${root} to see why, then run this command again.`,
        );
      return found.stdout
        .split("\0")
        .filter((path) => path !== "")
        .map((path) => path.slice(base.length + 1));
    },
  };
}

export function blobsAt(
  root: string,
  revision: string,
  paths: readonly string[],
): ReadonlyMap<string, string> {
  const blobs = new Map<string, string>();
  if (paths.length === 0) return blobs;
  const result = git(
    root,
    ["cat-file", "--batch"],
    {},
    Buffer.from(paths.map((path) => `${revision}:${path}\n`).join("")),
  );
  if (!result.ok)
    throw new Error(
      `git cat-file --batch could not read ${String(paths.length)} files at ${revision}: ${result.stderr.trim()}. Repair: run git cat-file -e ${revision} in ${root} to check that the commit exists, then run this command again.`,
    );
  let offset = 0;
  for (const path of paths) {
    const headerEnd = result.bytes.indexOf(10, offset);
    if (headerEnd === -1) break;
    const size = /^\S+ blob (\d+)$/.exec(
      result.bytes.subarray(offset, headerEnd).toString(),
    )?.[1];
    offset = headerEnd + 1;
    if (size === undefined) continue;
    const end = offset + Number(size);
    blobs.set(path, result.bytes.subarray(offset, end).toString());
    offset = end + 1;
  }
  return blobs;
}
