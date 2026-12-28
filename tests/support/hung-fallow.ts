import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  watch,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { write } from "./fixture-files.ts";
import { commitIn, git, initRepository } from "./git-fixture.ts";

export function fakeFallowFixture(
  folder: (prefix: string) => string,
  script: string,
): string {
  const root = folder("fallow-gate-hung-");
  initRepository(root);
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  const fallowBin = join(root, "node_modules/.bin/fallow");
  writeFileSync(fallowBin, script);
  chmodSync(fallowBin, 0o755);
  commitIn(root, "base", {
    ".gitignore": "node_modules\n",
    "package.json": '{"name":"fixture","private":true}\n',
    "src/index.ts": "export const one = 1;\n",
  });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  write(root, "src/index.ts", "export const one = 2;\n");
  git(root, "add", "--", "src/index.ts");
  return root;
}

export type RecordedPids = {
  readonly fallowPid: number;
  readonly grandchildPid: number;
};

export function readRecordedPids(pidFile: string): RecordedPids | undefined {
  if (!existsSync(pidFile)) return undefined;
  const parts = readFileSync(pidFile, "utf8").trim().split(/\s+/);
  const fallowPid = Number(parts[0]);
  const grandchildPid = Number(parts[1]);
  if (
    !Number.isSafeInteger(fallowPid) ||
    fallowPid <= 0 ||
    !Number.isSafeInteger(grandchildPid) ||
    grandchildPid <= 0
  )
    return undefined;
  return { fallowPid, grandchildPid };
}

export function forceKillProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    return;
  }
}

export function forceKillRecordedGroup(pidFile: string): void {
  const recorded = readRecordedPids(pidFile);
  if (recorded === undefined) return;
  forceKillProcessGroup(recorded.fallowPid);
  try {
    process.kill(recorded.grandchildPid, "SIGKILL");
  } catch {
    return;
  }
}

export function waitForRecordedPids(
  pidFile: string,
  timeoutMs: number,
): Promise<RecordedPids> {
  const existing = readRecordedPids(pidFile);
  if (existing !== undefined) return Promise.resolve(existing);
  return new Promise<RecordedPids>((resolve, reject) => {
    const watcher = watch(dirname(pidFile), () => {
      const recorded = readRecordedPids(pidFile);
      if (recorded === undefined) return;
      cleanup();
      resolve(recorded);
    });
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new Error(
          `Fake Fallow did not write ${pidFile} within ${timeoutMs} ms.`,
        ),
      );
    }, timeoutMs);
    function cleanup(): void {
      clearTimeout(timer);
      watcher.close();
    }
    const afterWatch = readRecordedPids(pidFile);
    if (afterWatch !== undefined) {
      cleanup();
      resolve(afterWatch);
    }
  });
}

export function hangingFallowScript(
  pidFile: string,
  ignoreTerm: boolean,
): string {
  return `${[
    "#!/bin/sh",
    ...(ignoreTerm ? ['trap "" TERM'] : []),
    "sleep 300 &",
    `printf '%s %s\\n' "$$" "$!" > "${pidFile}.tmp"`,
    `mv "${pidFile}.tmp" "${pidFile}"`,
    "wait",
  ].join("\n")}\n`;
}
