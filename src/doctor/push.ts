import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { decodeUtf8Strict } from "../shared/cli-error.ts";
import type { GitCommandResult } from "../shared/git-environment.ts";
import { formatCommandPath } from "../template-upgrade/template-upgrade.ts";

export type PushCheck = {
  readonly status: "ok" | "WARN" | "FAIL";
  readonly check: "push";
  readonly detail: string;
};

export const gitTimeoutMilliseconds = 4_000;
const scpSshPattern = /^(?:[^/@:]+@)?([^/@:]+):(.+)$/;
const scpSshBasePattern = /^(?:[^/@:]+@)?([^/@:]+):(.*)$/;
const urlSchemePattern = /^([a-z][a-z0-9+.-]*):\/\//i;
const pushInsteadOfKeyPattern = /^url\.(.+)\.pushinsteadof$/i;

interface PushInsteadOfRule {
  readonly key: string;
  readonly base: string;
  readonly insteadOf: string;
}

type PushInsteadOfRead =
  | { readonly kind: "rules"; readonly rules: readonly PushInsteadOfRule[] }
  | { readonly kind: "unavailable"; readonly reason: string };

function isSshBase(value: string): boolean {
  const schemeMatch = urlSchemePattern.exec(value);
  if (schemeMatch !== null) {
    const scheme = schemeMatch[1]?.toLowerCase();
    return scheme === "ssh" || scheme === "git+ssh";
  }
  return scpSshBasePattern.test(value);
}

function parsePushInsteadOfEntry(entry: string): PushInsteadOfRule | undefined {
  const separator = entry.indexOf("\n");
  if (separator <= 0) return undefined;
  const key = entry.slice(0, separator).trim();
  const insteadOf = entry.slice(separator + 1).trim();
  const base = pushInsteadOfKeyPattern.exec(key)?.[1];
  if (base === undefined || base === "" || insteadOf === "") return undefined;
  if (!isSshBase(base) || isSshBase(insteadOf)) return undefined;
  return { key: `url.${base}.pushInsteadOf`, base, insteadOf };
}

function readPushInsteadOfRules(options: {
  readonly root: string;
  readonly gitRead: (root: string, args: readonly string[]) => GitRead;
}): PushInsteadOfRead {
  const read = options.gitRead(options.root, [
    "config",
    "--null",
    "--get-regexp",
    "^url\\..*\\.pushinsteadof$",
  ]);
  if (!read.launched) return { kind: "unavailable", reason: read.reason };
  if (read.result.timedOut)
    return { kind: "unavailable", reason: "git config timed out" };
  if (read.result.exitCode === 1) return { kind: "rules", rules: [] };
  if (read.result.exitCode !== 0) {
    return {
      kind: "unavailable",
      reason: `git config exited ${String(read.result.exitCode)}`,
    };
  }
  try {
    const text = decodeUtf8Strict(
      read.result.stdout,
      "git pushInsteadOf config",
    );
    const rules = text
      .split("\0")
      .filter((entry) => entry !== "")
      .flatMap((entry) => {
        const parsed = parsePushInsteadOfEntry(entry);
        return parsed === undefined ? [] : [parsed];
      });
    return { kind: "rules", rules };
  } catch (error) {
    return {
      kind: "unavailable",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function readConfigUrls(
  options: {
    readonly root: string;
    readonly gitRead: (root: string, args: readonly string[]) => GitRead;
  },
  key: string,
): readonly string[] {
  const read = options.gitRead(options.root, ["config", "--get-all", key]);
  if (!read.launched || read.result.timedOut || read.result.exitCode !== 0)
    return [];
  const decoded = decodePushUrls(read.result.stdout);
  return decoded.ok ? decoded.urls : [];
}

function readConfiguredOriginUrls(options: {
  readonly root: string;
  readonly gitRead: (root: string, args: readonly string[]) => GitRead;
}): readonly string[] {
  const pushUrls = readConfigUrls(options, "remote.origin.pushurl");
  return pushUrls.length > 0
    ? pushUrls
    : readConfigUrls(options, "remote.origin.url");
}

function pushInsteadOfWarning(options: {
  readonly root: string;
  readonly urls: readonly string[];
  readonly gitRead: (root: string, args: readonly string[]) => GitRead;
}): PushCheck | undefined {
  if (!options.urls.some((url) => sshTarget(url) !== undefined))
    return undefined;
  const read = readPushInsteadOfRules(options);
  switch (read.kind) {
    case "unavailable":
      return undefined;
    case "rules": {
      if (read.rules.length === 0) return undefined;
      const rawUrls = readConfiguredOriginUrls(options);
      const matched = read.rules.find((rule) =>
        rawUrls.some(
          (raw) => !isSshBase(raw) && raw.startsWith(rule.insteadOf),
        ),
      );
      if (matched === undefined) return undefined;
      return {
        status: "WARN",
        check: "push",
        detail: `origin pushes over SSH because git config ${matched.key} rewrites ${matched.insteadOf} to ${matched.base}, which can drop while the pre-push fault replay runs. Repair: unset ${matched.key} with git config --unset-all ${formatCommandPath(matched.key)} (or remove it from ~/.gitconfig if set globally) so origin pushes over HTTPS.`,
      };
    }
    default: {
      const exhaustive: never = read;
      return exhaustive;
    }
  }
}

function sshTarget(url: string): { host: string; path: string } | undefined {
  const schemeMatch = urlSchemePattern.exec(url);
  if (schemeMatch !== null) {
    const scheme = schemeMatch[1]?.toLowerCase();
    if (scheme !== "ssh" && scheme !== "git+ssh") return undefined;
    try {
      const parsed = new URL(url);
      if (parsed.hostname === "") return undefined;
      return {
        host: parsed.hostname,
        path: parsed.pathname.replace(/^\/+/, ""),
      };
    } catch {
      return undefined;
    }
  }
  const scpMatch = scpSshPattern.exec(url);
  if (scpMatch === null) return undefined;
  const [, host, rawPath] = scpMatch;
  if (host === undefined || rawPath === undefined) return undefined;
  return { host, path: rawPath.replace(/^\/+/, "") };
}

function transportLabel(url: string): string {
  const scheme = urlSchemePattern.exec(url)?.[1]?.toLowerCase();
  if (scheme === "https") return "HTTPS";
  if (scheme === "http") return "HTTP";
  if (scheme !== undefined) return scheme;
  return "a local path";
}

export type GitRead =
  | { readonly launched: false; readonly reason: string }
  | { readonly launched: true; readonly result: GitCommandResult };

function firstLine(value: string): string {
  return value.trim().split("\n")[0]?.trim() ?? "";
}

const pushUrlsCommand = "git remote get-url --push --all origin";

function isNotRepository(exitCode: number, stderr: string): boolean {
  return exitCode === 128 && stderr.includes("fatal: not a git repository");
}

// Platform: git 2.56 reports a .git file whose gitdir is gone as "gitfile does not point to a valid repository"; older git says "not a git repository".
function gitFileRefused(exitCode: number, stderr: string): boolean {
  return (
    isNotRepository(exitCode, stderr) ||
    (exitCode === 128 &&
      stderr.includes("fatal: gitfile does not point to a valid repository"))
  );
}

function gitFileTarget(root: string): string | undefined {
  const gitFile = join(root, ".git");
  try {
    if (!statSync(gitFile).isFile()) return undefined;
    const line = /^gitdir:(.*)$/m.exec(readFileSync(gitFile, "utf8"))?.[1];
    return line === undefined ? undefined : resolve(root, line.trim());
  } catch {
    return undefined;
  }
}

function pushGitFailure(
  root: string,
  exitCode: number,
  stderrBytes: Uint8Array,
): PushCheck {
  const stderr = new TextDecoder("utf-8").decode(stderrBytes).trim();
  const gitdir = gitFileRefused(exitCode, stderr)
    ? gitFileTarget(root)
    : undefined;
  if (gitdir !== undefined)
    return {
      status: "FAIL",
      check: "push",
      detail: `.git points at gitdir ${gitdir}, which git cannot open as a repository. Repair: if the main checkout moved, run git -C <main checkout> worktree repair ${formatCommandPath(root)}; if its worktree entry was pruned, recreate this worktree with git worktree add.`,
    };
  if (
    (exitCode === 2 && stderr.includes("No such remote 'origin'")) ||
    isNotRepository(exitCode, stderr)
  )
    return {
      status: "ok",
      check: "push",
      detail: "no origin push URL to check.",
    };
  const reason = firstLine(stderr);
  const problem =
    reason === ""
      ? `${pushUrlsCommand} exited ${String(exitCode)}.`
      : `${pushUrlsCommand} exited ${String(exitCode)} (${reason}).`;
  return {
    status: "WARN",
    check: "push",
    detail: `${problem} Repair: run ${pushUrlsCommand} in the repository root to see why.`,
  };
}

function decodePushUrls(
  stdoutBytes: Uint8Array,
):
  | { readonly ok: true; readonly urls: readonly string[] }
  | { readonly ok: false; readonly result: PushCheck } {
  try {
    return {
      ok: true,
      urls: decodeUtf8Strict(stdoutBytes, "origin push URL")
        .split("\n")
        .map((url) => url.trim())
        .filter((url) => url !== ""),
    };
  } catch (error) {
    const reason = firstLine(
      error instanceof Error ? error.message : String(error),
    );
    return {
      ok: false,
      result: {
        status: "WARN",
        check: "push",
        detail: `origin push URL could not be decoded (${reason}). Repair: check the origin push URL in .git/config.`,
      },
    };
  }
}

function exactPattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function sshRepair(
  url: string,
  https: string,
  copies: number,
  push: string,
): string {
  const pattern = formatCommandPath(`^${exactPattern(url)}$`);
  if (copies === 1)
    return `git remote set-url${push} origin ${formatCommandPath(https)} ${pattern}`;
  return `git remote set-url --add${push} origin ${formatCommandPath(https)} && git remote set-url --delete${push} origin ${pattern}`;
}

function sshPushWarning(
  urls: readonly string[],
  pushUrlSet: () => boolean,
): PushCheck | undefined {
  const sshUrls = [...new Set(urls)].flatMap((url) => {
    const ssh = sshTarget(url);
    return ssh === undefined
      ? []
      : [{ url, https: `https://${ssh.host}/${ssh.path}` }];
  });
  const [only] = sshUrls;
  if (only === undefined) return undefined;
  if (urls.length === 1)
    return {
      status: "WARN",
      check: "push",
      detail: `origin pushes over SSH, which can drop while the pre-push fault replay runs. Repair: git remote set-url --push origin ${formatCommandPath(only.https)}`,
    };
  const push = pushUrlSet() ? " --push" : "";
  const named = sshUrls.map(({ url }) => url).join(" and ");
  const repairs = sshUrls
    .map(({ url, https }) =>
      sshRepair(url, https, urls.filter((entry) => entry === url).length, push),
    )
    .join(" && ");
  return {
    status: "WARN",
    check: "push",
    detail: `origin pushes over SSH to ${named}, which can drop while the pre-push fault replay runs. Repair: ${repairs}`,
  };
}

export function pushCheck(
  root: string,
  gitRead: (root: string, args: readonly string[]) => GitRead,
): PushCheck {
  const read = gitRead(root, [
    "remote",
    "get-url",
    "--push",
    "--all",
    "origin",
  ]);
  if (!read.launched)
    return {
      status: "WARN",
      check: "push",
      detail: `git could not start (${firstLine(read.reason)}). Repair: install git or add it to PATH.`,
    };
  const { result } = read;
  if (result.timedOut)
    return {
      status: "WARN",
      check: "push",
      detail: `${pushUrlsCommand} timed out after ${gitTimeoutMilliseconds} ms. Repair: run ${pushUrlsCommand} in the repository root to see why it hung.`,
    };
  if (result.exitCode !== 0)
    return pushGitFailure(root, result.exitCode, result.stderr);
  const decoded = decodePushUrls(result.stdout);
  if (!decoded.ok) return decoded.result;
  const { urls } = decoded;
  if (urls.length === 0)
    return {
      status: "ok",
      check: "push",
      detail: "no origin push URL to check.",
    };
  const rewriteWarning = pushInsteadOfWarning({ root, urls, gitRead });
  if (rewriteWarning !== undefined) return rewriteWarning;
  const warning = sshPushWarning(urls, () => {
    const config = gitRead(root, [
      "config",
      "--get-all",
      "remote.origin.pushurl",
    ]);
    return !(
      config.launched &&
      !config.result.timedOut &&
      config.result.exitCode === 1
    );
  });
  if (warning !== undefined) return warning;
  const transports = [...new Set(urls.map(transportLabel))].join(" and ");
  return {
    status: "ok",
    check: "push",
    detail: `origin pushes over ${transports}.`,
  };
}
