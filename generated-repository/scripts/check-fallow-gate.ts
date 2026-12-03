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
const ruleSeverityPrefix = "rule-severity: ";
const templateRecordFiles = [".template.json", ".cli-design-template.json"];
const ignorePatternEvidence =
  /^(ignorePatterns|entry|boundaries\.coverage\.allowUnmatched):\s*\+\s*(.+)$/u;
const upgradeSkipListLine = /^\s*-\s+adds `([^`]+)` to Fallow's skip list\s*$/u;
const upgradeRuleSeverityLine =
  /^\s*-\s+relaxes `([^`]+)` in Fallow's rules\s*$/u;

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

const gitTimeoutMilliseconds = 15_000;
const gitHardening: Readonly<Record<string, string>> = {
  GIT_OPTIONAL_LOCKS: "0",
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_NO_REPLACE_OBJECTS: "1",
};

function git(
  root: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Finished {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: root,
    env: { ...withoutRepositoryLocation(env), ...gitHardening },
    stdout: "pipe",
    stderr: "pipe",
    timeout: gitTimeoutMilliseconds,
    killSignal: "SIGKILL",
  });
  if (result.exitedDueToTimeout)
    throw failure(
      `git ${args[0] ?? ""} did not finish within ${gitTimeoutMilliseconds} ms.`,
      "resolve the Git lock or slow disk, then run the check again.",
    );
  return {
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
    code: result.exitCode,
  };
}

function hasRemoteMain(
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    git(
      root,
      [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/remotes/${remoteMain}^{commit}`,
      ],
      env,
    ).code === 0
  );
}

function hasHeadCommit(
  root: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return (
    git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], env)
      .code === 0
  );
}

function failure(reason: string, repair: string): Error {
  return new Error(`${check}: ${reason} Repair: ${repair}`);
}

export function planGate(
  root: string,
  head: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): GatePlan {
  if (!hasRemoteMain(root, env))
    return {
      base: "HEAD",
      notice: `${check}: ${remoteMain} is missing, so the Fallow gate compares with HEAD only (this repository has no remote main to compare with). Repair: run git fetch origin main to compare with the merge base.`,
    };
  const mergeBase = git(root, ["merge-base", remoteMain, head], env);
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
    "-c",
    "user.name=fallow-gate",
    "-c",
    "user.email=fallow-gate@local",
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

function readTemplateRevisionAt(
  root: string,
  rev: string,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  for (const file of templateRecordFiles) {
    const shown = git(root, ["show", `${rev}:${file}`], env);
    if (shown.code !== 0 || shown.stdout === "") continue;
    try {
      const parsed = asRecord(JSON.parse(shown.stdout));
      if (
        typeof parsed?.templateRevision === "string" &&
        parsed.templateRevision !== ""
      ) {
        return parsed.templateRevision;
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

function parseUpgradeCommitPatterns(body: string): string[] {
  const entries: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const skipMatch = upgradeSkipListLine.exec(line);
    if (skipMatch?.[1] !== undefined) {
      entries.push(skipMatch[1]);
      continue;
    }
    const ruleMatch = upgradeRuleSeverityLine.exec(line);
    if (ruleMatch?.[1] !== undefined) {
      entries.push(`${ruleSeverityPrefix}${ruleMatch[1]}`);
    }
  }
  return entries;
}

function upgradeCommitAllowedPatterns(
  root: string,
  base: string,
  head: string,
  env: Readonly<Record<string, string | undefined>>,
  checkWorkingTreeClean: boolean,
): ReadonlySet<string> {
  if (base === head) return new Set();
  const baseRevision = readTemplateRevisionAt(root, base, env);
  const headRevision = readTemplateRevisionAt(root, head, env);
  if (
    baseRevision === undefined ||
    headRevision === undefined ||
    baseRevision === headRevision
  ) {
    return new Set();
  }
  if (checkWorkingTreeClean) {
    const dirty = git(
      root,
      ["diff", "--quiet", head, "--", ".fallowrc.json"],
      env,
    );
    if (dirty.code !== 0) return new Set();
  }
  const commits = git(
    root,
    ["log", "--format=%H", `${base}..${head}`, "--", ".template.json"],
    env,
  );
  if (commits.code !== 0 || commits.stdout === "") return new Set();
  const allowed = new Set<string>();
  for (const sha of commits.stdout.split(/\r?\n/).filter(Boolean)) {
    const body = git(root, ["log", "-1", "--format=%B", sha], env);
    if (body.code !== 0) continue;
    for (const entry of parseUpgradeCommitPatterns(body.stdout)) {
      allowed.add(entry);
    }
  }
  return allowed;
}

function combinedAllowedPatterns(
  env: Readonly<Record<string, string | undefined>>,
  root: string,
  base: string,
  head: string,
  checkWorkingTreeClean: boolean,
): ReadonlySet<string> {
  const fromEnv = allowedUpgradeIgnorePatterns(env);
  if (fromEnv.size > 0) return fromEnv;
  return upgradeCommitAllowedPatterns(
    root,
    base,
    head,
    env,
    checkWorkingTreeClean,
  );
}

function isAllowedIgnoreFinding(
  entry: unknown,
  allowed: ReadonlySet<string>,
): boolean {
  const finding = asRecord(entry);
  if (
    finding?.rule !== "weakened-tests" ||
    finding.path !== ".fallowrc.json" ||
    typeof finding.evidence !== "string"
  ) {
    return false;
  }
  if (finding.kind === "ignore-pattern") {
    const match = ignorePatternEvidence.exec(finding.evidence);
    const field = match?.[1];
    const pattern = match?.[2]?.trim();
    if (field === undefined || pattern === undefined) return false;
    const key = field === "ignorePatterns" ? pattern : `${field}: ${pattern}`;
    return allowed.has(key);
  }
  if (finding.kind === "rule-severity") {
    return allowed.has(`${ruleSeverityPrefix}${finding.evidence.trim()}`);
  }
  return false;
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
    if (!hasRemoteMain(tree, env) && !hasHeadCommit(tree, env)) {
      say(
        `${check}: no commit exists yet, so the Fallow diff gate has nothing to compare; commit once to enable diff checks.`,
      );
      return { stdout: "", stderr: "", code: 0 };
    }
    const audit = planGate(tree, "HEAD", env);
    if (audit.notice !== null) say(audit.notice);
    const result = runFallow(
      tree,
      tree,
      ["--base", audit.base, ...common, "--format", "json"],
      withoutRepositoryLocation(env),
    );
    const allowed = combinedAllowedPatterns(
      env,
      tree,
      audit.base,
      "HEAD",
      true,
    );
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
