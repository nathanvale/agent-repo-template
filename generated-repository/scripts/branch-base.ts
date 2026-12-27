import { type Env, withoutRepositoryLocation } from "./fallow-process.ts";
import { decodeStrict } from "./strict-text.ts";

const remoteMain = "origin/main";
const remoteMainRef = `refs/remotes/${remoteMain}`;
const localMainRef = "refs/heads/main";
const gitTimeoutMilliseconds = 15_000;
const gitMaxBufferBytes = 16 * 1024 * 1024;
const gitHardening: Readonly<Record<string, string>> = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_REPLACE_OBJECTS: "1",
};

type BranchBaseSource = "base" | "origin-main" | "local-main" | "first-commit";

export type BranchBase =
  | {
      readonly kind: "base";
      readonly base: string;
      readonly source: BranchBaseSource;
    }
  | {
      readonly kind: "nothing-to-compare";
      readonly reason: string;
      readonly repair: string;
    }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

type GitResult =
  | { readonly kind: "ok"; readonly stdout: string }
  | { readonly kind: "failed"; readonly exitCode: number }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

type MergeBaseResult =
  | { readonly kind: "ok"; readonly stdout: string }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

type MergeBaseInput = {
  readonly root: string;
  readonly left: string;
  readonly right: string;
  readonly label: string;
  readonly head: string;
  readonly env: Env;
};

function isValidRevision(revision: string): boolean {
  return (
    revision.length > 0 &&
    !revision.startsWith("-") &&
    !/[\0\r\n\s]/.test(revision)
  );
}

function runGit(root: string, args: readonly string[], env: Env): GitResult {
  const run = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: { ...withoutRepositoryLocation(env), ...gitHardening },
    stdout: "pipe",
    stderr: "pipe",
    timeout: gitTimeoutMilliseconds,
    maxBuffer: gitMaxBufferBytes,
    killSignal: "SIGKILL",
  });
  if (run.exitedDueToTimeout)
    return {
      kind: "refused",
      cause: `git ${args[0] ?? ""} did not finish within ${gitTimeoutMilliseconds} ms`,
      repair: "resolve the Git lock or slow disk, then run the check again",
    };
  if (run.signalCode !== null && run.signalCode !== undefined)
    return {
      kind: "refused",
      cause: `git ${args[0] ?? ""} stopped on signal ${String(run.signalCode)}`,
      repair: "find what stopped git, then run the check again",
    };
  if (run.exitCode !== 0) return { kind: "failed", exitCode: run.exitCode };
  const decoded = decodeStrict(run.stdout);
  if (decoded.kind === "not-utf8")
    return {
      kind: "refused",
      cause: `git ${args[0] ?? ""} produced bytes that are not valid UTF-8`,
      repair: "fix the non-UTF-8 bytes in Git output, then run the check again",
    };
  return { kind: "ok", stdout: decoded.text.trim() };
}

function resolveCommit(root: string, revision: string, env: Env): GitResult {
  return runGit(
    root,
    ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`],
    env,
  );
}

function resolveMergeBase(input: MergeBaseInput): MergeBaseResult {
  const result = runGit(
    input.root,
    ["merge-base", input.left, input.right],
    input.env,
  );
  if (result.kind !== "failed") return result;
  const repair =
    input.label === remoteMain
      ? "fetch full history with git fetch --unshallow origin main, or pass a shared ancestor with BASE=<commit>, then run the check again"
      : "pass a shared ancestor with BASE=<commit>, or push main with git push -u origin main, then run the check again";
  return {
    kind: "refused",
    cause: `${input.label} shares no history with ${input.head}`,
    repair,
  };
}

function mergeBaseOrCommit(options: {
  readonly root: string;
  readonly baseSha: string;
  readonly label: string;
  readonly head: string;
  readonly source: "base" | "origin-main";
  readonly env: Env;
}): BranchBase {
  const headCommit = resolveCommit(options.root, options.head, options.env);
  if (headCommit.kind === "refused") return headCommit;
  if (headCommit.kind === "failed")
    return { kind: "base", base: options.baseSha, source: options.source };
  const merged = resolveMergeBase({
    root: options.root,
    left: options.baseSha,
    right: headCommit.stdout,
    label: options.label,
    head: options.head,
    env: options.env,
  });
  if (merged.kind === "refused") return merged;
  return { kind: "base", base: merged.stdout, source: options.source };
}

function resolveExplicitBase(
  root: string,
  base: string,
  head: string,
  env: Env,
): BranchBase {
  if (!isValidRevision(base))
    return {
      kind: "refused",
      cause: `Base ${JSON.stringify(base)} is not a valid Git revision`,
      repair:
        "pass a valid commit or ref with BASE=<commit>, or unset BASE, then run the check again",
    };
  const verified = resolveCommit(root, base, env);
  if (verified.kind === "refused") return verified;
  if (verified.kind === "failed")
    return {
      kind: "refused",
      cause: `Base ${JSON.stringify(base)} does not resolve to a commit`,
      repair:
        "pass a commit or ref that this repository holds with BASE=<commit>, or unset BASE, then run the check again",
    };
  return mergeBaseOrCommit({
    root,
    baseSha: verified.stdout,
    label: base,
    head,
    source: "base",
    env,
  });
}

function resolveFromLocalMain(
  root: string,
  head: string,
  headSha: string,
  env: Env,
): BranchBase | undefined {
  const localMain = resolveCommit(root, localMainRef, env);
  if (localMain.kind === "refused") return localMain;
  if (localMain.kind === "failed") return undefined;
  const merged = resolveMergeBase({
    root,
    left: localMain.stdout,
    right: headSha,
    label: "local main",
    head,
    env,
  });
  if (merged.kind === "refused") return merged;
  if (merged.stdout === headSha)
    return {
      kind: "nothing-to-compare",
      reason:
        "there is nothing to compare yet (HEAD is at or behind local main and origin/main is missing)",
      repair: "push main with git push -u origin main, or pass BASE=<commit>",
    };
  return { kind: "base", base: merged.stdout, source: "local-main" };
}

function resolveFromRoots(root: string, headSha: string, env: Env): BranchBase {
  const shallow = runGit(root, ["rev-parse", "--is-shallow-repository"], env);
  if (shallow.kind === "refused") return shallow;
  if (shallow.kind === "ok" && shallow.stdout === "true")
    return {
      kind: "refused",
      cause:
        "This clone is shallow and origin/main is missing, so its oldest commit is not the repository's first commit",
      repair:
        "fetch full history with git fetch --unshallow, or pass the base commit with BASE=<commit>, then run the check again",
    };
  const rootsResult = runGit(
    root,
    ["rev-list", "--max-parents=0", headSha],
    env,
  );
  if (rootsResult.kind === "refused") return rootsResult;
  if (rootsResult.kind === "failed")
    return {
      kind: "refused",
      cause:
        "Git could not read this branch's history to find its first commit",
      repair:
        "repair the repository history (git fsck names what is missing), or pass the base commit with BASE=<commit>, then run the check again",
    };
  const roots = rootsResult.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (roots.length === 1 && roots[0] === headSha)
    return {
      kind: "nothing-to-compare",
      reason:
        "there is nothing to compare yet (only one commit and no origin/main)",
      repair: "push main with git push -u origin main, or pass BASE=<commit>",
    };
  if (roots.length === 1 && roots[0] !== undefined)
    return { kind: "base", base: roots[0], source: "first-commit" };
  return {
    kind: "refused",
    cause: `This repository has ${roots.length} root commits and no origin/main, so the check cannot pick a base commit`,
    repair:
      "pass the base commit with BASE=<commit>, or push main with git push -u origin main, then run the check again",
  };
}

function resolveWithoutOriginMain(
  root: string,
  head: string,
  headSha: string,
  env: Env,
): BranchBase {
  const symbolic = runGit(root, ["symbolic-ref", "--quiet", "HEAD"], env);
  if (symbolic.kind === "refused") return symbolic;
  const onMain = symbolic.kind === "ok" && symbolic.stdout === localMainRef;
  if (!onMain) {
    const fromMain = resolveFromLocalMain(root, head, headSha, env);
    if (fromMain !== undefined) return fromMain;
  }
  return resolveFromRoots(root, headSha, env);
}

export function resolveBranchBase(
  root: string,
  env: Env = process.env,
  head = "HEAD",
): BranchBase {
  if (!isValidRevision(head))
    return {
      kind: "refused",
      cause: `Head ${JSON.stringify(head)} is not a valid Git revision`,
      repair: "pass a valid Git revision for head, then run the check again",
    };

  if (env.BASE !== undefined && env.BASE !== "")
    return resolveExplicitBase(root, env.BASE, head, env);

  const remote = resolveCommit(root, remoteMainRef, env);
  if (remote.kind === "refused") return remote;
  if (remote.kind === "ok")
    return mergeBaseOrCommit({
      root,
      baseSha: remote.stdout,
      label: remoteMain,
      head,
      source: "origin-main",
      env,
    });

  const gitDir = runGit(root, ["rev-parse", "--git-dir"], env);
  if (gitDir.kind === "refused") return gitDir;
  if (gitDir.kind === "failed")
    return {
      kind: "refused",
      cause: "This folder is not a Git repository",
      repair:
        "run the check inside a Git repository, or pass BASE=<commit> once initialized",
    };

  const headCommit = resolveCommit(root, head, env);
  if (headCommit.kind === "refused") return headCommit;
  if (headCommit.kind === "failed")
    return {
      kind: "nothing-to-compare",
      reason: "no commit exists yet and origin/main is missing",
      repair: "push main with git push -u origin main, or pass BASE=<commit>",
    };

  return resolveWithoutOriginMain(root, head, headCommit.stdout, env);
}
