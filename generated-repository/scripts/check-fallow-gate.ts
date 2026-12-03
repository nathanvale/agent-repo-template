import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repositoryLocation: readonly string[] = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
];

function withoutRepositoryLocation(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !repositoryLocation.includes(name)),
  );
}

const check = "quality:fallow:gate";
const remoteMain = "origin/main";
const common = ["--baseline-mode", "identity", "--quiet"];
const usage = `Usage: bun run ${check} [--staged]\n`;
const upgradeIgnoreEnv = "TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS";
const ignorePatternEvidence =
  /^(ignorePatterns|entry|boundaries\.coverage\.allowUnmatched):\s*\+\s*(.+)$/u;

export type Finished = {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
};

export type Written = (text: string) => void;

export type GatePlan = {
  readonly base: string;
  readonly notice: string | null;
};

function git(
  root: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Finished {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: { ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
    code: result.exitCode,
  };
}

function hasRemoteMain(root: string): boolean {
  return (
    git(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/remotes/${remoteMain}^{commit}`,
    ]).code === 0
  );
}

function hasHeadCommit(root: string): boolean {
  return (
    git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).code === 0
  );
}

function failure(reason: string, repair: string): Error {
  return new Error(`${check}: ${reason} Repair: ${repair}`);
}

export function planGate(root: string, head: string): GatePlan {
  if (!hasRemoteMain(root))
    return {
      base: "HEAD",
      notice: `${check}: ${remoteMain} is missing, so the Fallow gate compares with HEAD only (this repository has no remote main to compare with). Repair: run git fetch origin main to compare with the merge base.`,
    };
  const mergeBase = git(root, ["merge-base", remoteMain, head]);
  if (mergeBase.code !== 0 || mergeBase.stdout === "")
    throw failure(
      `${remoteMain} shares no history with ${head}.`,
      "fetch full history with git fetch --unshallow origin main, then run the check again.",
    );
  return { base: mergeBase.stdout, notice: null };
}

function runFallow(
  root: string,
  tree: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = withoutRepositoryLocation(
    process.env,
  ),
): Finished {
  const fallow = join(root, "node_modules/.bin/fallow");
  if (!existsSync(fallow))
    throw failure(
      `${fallow} is missing.`,
      "run bun install --frozen-lockfile, then run the check again.",
    );
  const result = Bun.spawnSync([fallow, "audit", ...args], {
    cwd: tree,
    env: { ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    code: result.exitCode,
  };
}

function mergeParents(root: string): string[] {
  const path = git(root, ["rev-parse", "--git-path", "MERGE_HEAD"]).stdout;
  const file = path.startsWith("/") ? path : join(root, path);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean);
}

function stagedCommit(root: string): string {
  const tree = git(root, ["write-tree"]);
  if (tree.code !== 0)
    throw failure(
      `git could not write the staged tree: ${tree.stderr}.`,
      "resolve the unmerged paths, stage the result, then run the check again.",
    );
  const parents = ["HEAD", ...mergeParents(root)].flatMap((parent) => [
    "-p",
    parent,
  ]);
  const commit = git(root, [
    "commit-tree",
    ...parents,
    "-m",
    "pre-commit fallow audit",
    tree.stdout,
  ]);
  if (commit.code !== 0)
    throw failure(
      `git could not commit the staged tree: ${commit.stderr}.`,
      "fix the Git error above, then run the check again.",
    );
  return commit.stdout;
}

function removeScratch(root: string, scratch: string, tree: string): void {
  const link = join(tree, "node_modules");
  if (existsSync(link) && lstatSync(link).isSymbolicLink()) rmSync(link);
  const removed = git(
    root,
    ["worktree", "remove", "--force", tree],
    withoutRepositoryLocation(process.env),
  );
  if (removed.code !== 0)
    process.stderr.write(
      `${check}: could not remove the temporary worktree ${tree}. Repair: run git worktree prune.\n`,
    );
  rmSync(scratch, { force: true, recursive: true });
}

function gateStagedTree(
  root: string,
  say: Written,
  env: Readonly<Record<string, string | undefined>>,
): Finished {
  const allowed = allowedUpgradeIgnorePatterns(env);
  const formatArgs = allowed.size > 0 ? ["--format", "json"] : [];
  if (!hasRemoteMain(root)) {
    if (!hasHeadCommit(root)) {
      say(
        `${check}: no commit exists yet, so the Fallow diff gate has nothing to compare; commit once to enable diff checks.`,
      );
      return { stdout: "", stderr: "", code: 0 };
    }
    say(planGate(root, "HEAD").notice ?? "");
    const result = runFallow(
      root,
      root,
      ["--staged", ...common, ...formatArgs],
      env,
    );
    if (result.code !== 0 && onlyAllowedIgnoreFindings(result.stdout, allowed))
      return { stdout: result.stdout, stderr: result.stderr, code: 0 };
    return result;
  }
  const commit = stagedCommit(root);
  const scratch = mkdtempSync(join(tmpdir(), "fallow-audit-"));
  const tree = join(scratch, "tree");
  try {
    const added = git(
      root,
      ["worktree", "add", "--quiet", "--detach", tree, commit],
      withoutRepositoryLocation(process.env),
    );
    if (added.code !== 0)
      throw failure(
        `git could not open the staged tree in a temporary worktree: ${added.stderr}.`,
        "run git worktree prune, then run the check again.",
      );
    symlinkSync(join(root, "node_modules"), join(tree, "node_modules"));
    const result = runFallow(root, tree, [
      "--base",
      planGate(root, commit).base,
      ...common,
      ...formatArgs,
    ]);
    if (result.code !== 0 && onlyAllowedIgnoreFindings(result.stdout, allowed))
      return { stdout: result.stdout, stderr: result.stderr, code: 0 };
    return result;
  } finally {
    removeScratch(root, scratch, tree);
  }
}

function allowedUpgradeIgnorePatterns(
  env: Readonly<Record<string, string | undefined>>,
): ReadonlySet<string> {
  const raw = env[upgradeIgnoreEnv];
  if (raw === undefined || raw === "") return new Set();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return new Set();
  }
  if (!Array.isArray(parsed)) return new Set();
  return new Set(
    parsed.filter(
      (entry): entry is string => typeof entry === "string" && entry !== "",
    ),
  );
}

function asRecord(
  value: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.fromEntries(Object.entries(value));
}

function isZeroKeys(
  record: Readonly<Record<string, unknown>> | undefined,
  keys: readonly string[],
): boolean {
  return record !== undefined && keys.every((key) => record[key] === 0);
}

function findAuditReport(
  stdout: string,
): Readonly<Record<string, unknown>> | undefined {
  let parsed: Readonly<Record<string, unknown>> | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) continue;
    try {
      const obj = asRecord(JSON.parse(trimmed));
      if (obj?.kind === "audit") parsed = obj;
    } catch {
      continue;
    }
  }
  return parsed;
}

function hasZeroOtherIssues(
  parsed: Readonly<Record<string, unknown>>,
): boolean {
  return isZeroKeys(asRecord(parsed.attribution), [
    "dead_code_introduced",
    "complexity_introduced",
    "complexity_worsened",
    "duplication_introduced",
    "styling_introduced",
  ]);
}

function isAllowedIgnoreFinding(
  entry: unknown,
  allowed: ReadonlySet<string>,
): boolean {
  const finding = asRecord(entry);
  if (
    finding?.rule !== "weakened-tests" ||
    finding.kind !== "ignore-pattern" ||
    finding.path !== ".fallowrc.json" ||
    typeof finding.evidence !== "string"
  ) {
    return false;
  }
  const match = ignorePatternEvidence.exec(finding.evidence);
  const field = match?.[1];
  const pattern = match?.[2]?.trim();
  if (field === undefined || pattern === undefined) return false;
  const key = field === "ignorePatterns" ? pattern : `${field}: ${pattern}`;
  return allowed.has(key);
}

function onlyAllowedIgnoreFindings(
  stdout: string,
  allowed: ReadonlySet<string>,
): boolean {
  if (allowed.size === 0) return false;
  const parsed = findAuditReport(stdout);
  if (parsed?.verdict !== "fail" || !hasZeroOtherIssues(parsed)) return false;
  const diffRisk = asRecord(parsed.diff_risk);
  const findings = Array.isArray(diffRisk?.findings) ? diffRisk.findings : [];
  return (
    findings.length > 0 &&
    findings.every((entry) => isAllowedIgnoreFinding(entry, allowed))
  );
}

export function runFallowGate(
  args: readonly string[],
  root: string,
  say: Written = (text) => process.stderr.write(`${text}\n`),
  env: Readonly<Record<string, string | undefined>> = process.env,
): Finished {
  const staged = args[0] === "--staged";
  if (args.length > 1 || (args.length === 1 && !staged))
    return { stdout: "", stderr: usage, code: 2 };
  try {
    const tree = realpathSync(root);
    if (staged) return gateStagedTree(tree, say, env);
    if (!hasRemoteMain(tree) && !hasHeadCommit(tree)) {
      say(
        `${check}: no commit exists yet, so the Fallow diff gate has nothing to compare; commit once to enable diff checks.`,
      );
      return { stdout: "", stderr: "", code: 0 };
    }
    const audit = planGate(tree, "HEAD");
    if (audit.notice !== null) say(audit.notice);
    const result = runFallow(tree, tree, [
      "--base",
      audit.base,
      ...common,
      "--format",
      "json",
    ]);
    const allowed = allowedUpgradeIgnorePatterns(env);
    if (
      result.code !== 0 &&
      onlyAllowedIgnoreFindings(result.stdout, allowed)
    ) {
      return { stdout: result.stdout, stderr: result.stderr, code: 0 };
    }
    return result;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { stdout: "", stderr: `${reason}\n`, code: 2 };
  }
}

if (import.meta.main) {
  const result = runFallowGate(process.argv.slice(2), process.cwd());
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
