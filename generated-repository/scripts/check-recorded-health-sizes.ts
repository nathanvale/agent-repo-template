import { join, resolve } from "node:path";
import {
  runFallowHealthAtBaseSettings,
  runGit,
} from "./fallow-health-at-base-settings.ts";
import {
  compareRecordedHealthGrowth,
  type HealthCountEntry,
  type RecordedHealthHits,
} from "./recorded-health-growth.ts";
import {
  type CommittedText,
  compareRecordedHitKeys,
} from "./recorded-hit-keys.ts";

type Options = {
  readonly base: string;
  readonly head: string;
  readonly root: string;
  readonly fallow: string;
};
type CountTable = Map<string, Map<string, HealthCountEntry>>;

const DEAD_CODE_FILE = "recorded-hits/fallow-dead-code.json";
const DUPES_FILE = "recorded-hits/fallow-duplicates.json";
const APPROVALS_FILE = "recorded-hits/fallow-approvals.json";
const HEALTH_FILE = "recorded-hits/fallow-health.json";
const ESLINT_FILE = "recorded-hits/eslint-suppressions.json";
const HEALTH_KEYS = [
  "kind",
  "finding_counts",
  "identity_finding_counts",
  "runtime_coverage_findings",
  "target_keys",
  "approved",
  "file_lines_categories",
] as const;
const UNREAD_HEALTH_KEYS = new Set(["approved", "file_lines_categories"]);
const KNOWN_FLAGS = new Set(["--base", "--head", "--root", "--fallow"]);

function byCodeUnit(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sortedEntries<T>(
  map?: ReadonlyMap<string, T>,
): readonly (readonly [string, T])[] {
  return [...(map ?? [])].toSorted(([left], [right]) =>
    byCodeUnit(left, right),
  );
}

function fail(message: string): never {
  throw new Error(message);
}

function refuseShape(where: string, shape: string): never {
  fail(
    `${where} is not ${shape}, so the recorded health sizes check cannot read it. Repair: restore that shape, then run this check again.`,
  );
}

function resolveCommit(root: string, revision: string): string {
  const result = runGit(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${revision}^{commit}`,
  ]);
  if (result.exitCode !== 0) {
    fail(
      `git cannot resolve commit ${revision}: ${result.stderr.trim() || `exit ${result.exitCode}`}. Repair: fetch ${revision} with full history, then run this check again.`,
    );
  }
  return result.stdout.trim();
}

function readCommittedFile(
  root: string,
  revision: string,
  file: string,
): string | undefined {
  const listed = runGit(root, ["ls-tree", revision, "--", file]);
  if (listed.exitCode === 0 && listed.stdout === "") return undefined;
  const shown = runGit(root, ["show", `${revision}:${file}`]);
  if (listed.exitCode !== 0 || shown.exitCode !== 0) {
    const reason = [listed.stderr.trim(), shown.stderr.trim()]
      .filter(Boolean)
      .join(" ");
    fail(
      `git cannot read ${file} at ${revision}: ${reason || `exit ${shown.exitCode}`}. Repair: run git fsck, or fetch ${revision} with full history, then run this check again.`,
    );
  }
  return shown.stdout;
}

function readCommittedWithFallback(
  root: string,
  revision: string,
  file: string,
  legacyFile?: string,
): string | undefined {
  return (
    readCommittedFile(root, revision, file) ??
    (legacyFile === undefined
      ? undefined
      : readCommittedFile(root, revision, legacyFile))
  );
}

function toCommittedText(raw: string | undefined): CommittedText {
  return raw === undefined
    ? { kind: "absent" }
    : { kind: "present", text: raw };
}

function asOwnMap(
  value: unknown,
  where: string,
  shape: string,
  allowedKeys?: readonly string[],
): Map<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return refuseShape(where, shape);
  }
  const own = new Map<string, unknown>(Object.entries(value));
  if (
    allowedKeys !== undefined &&
    [...own.keys()].some((key) => !allowedKeys.includes(key))
  ) {
    return refuseShape(where, shape);
  }
  return own;
}

function parseJson(text: string, where: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    fail(
      `${where} is not valid JSON: ${error instanceof Error ? error.message : String(error)}. Repair: restore valid JSON, then run this check again.`,
    );
  }
}

function parseCountEntry(
  value: unknown,
  where: string,
  shape: string,
): HealthCountEntry {
  const own = asOwnMap(value, where, shape, ["count", "approved"]);
  const count = own.get("count");
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
    return refuseShape(where, shape);
  }
  const approved = own.get("approved");
  if (approved !== undefined && typeof approved !== "string") {
    return refuseShape(where, shape);
  }
  const trimmed = approved?.trim();
  return { count, approved: trimmed === "" ? undefined : trimmed };
}

function parseCountTable(
  value: unknown,
  where: string,
  shape: string,
): CountTable {
  const table: CountTable = new Map();
  for (const [key, kindsValue] of asOwnMap(value, where, shape)) {
    const kinds = new Map<string, HealthCountEntry>();
    for (const [kind, record] of asOwnMap(kindsValue, where, shape)) {
      kinds.set(kind, parseCountEntry(record, where, shape));
    }
    table.set(key, kinds);
  }
  return table;
}

function parseHealthHits(text: string, revision: string): RecordedHealthHits {
  const where = `${HEALTH_FILE} at ${revision}`;
  const keyList = HEALTH_KEYS.map((key) =>
    UNREAD_HEALTH_KEYS.has(key) ? `${key}?` : key,
  ).join(", ");
  const shape = `{ ${keyList} } as fallow health --baseline-mode identity --save-baseline writes it`;
  const own = asOwnMap(parseJson(text, where), where, shape, HEALTH_KEYS);
  if (own.get("kind") !== "health") return refuseShape(where, shape);
  const rawCounts = own.get("finding_counts");
  const findingCounts =
    rawCounts === undefined
      ? undefined
      : parseCountTable(rawCounts, where, shape);
  for (const field of ["runtime_coverage_findings", "target_keys"]) {
    const list = own.get(field);
    if (!Array.isArray(list) || list.some((item) => typeof item !== "string")) {
      return refuseShape(where, shape);
    }
  }
  const identities = own.get("identity_finding_counts");
  if (identities === undefined) {
    if (findingCounts !== undefined && findingCounts.size > 0) {
      return refuseShape(where, shape);
    }
    return { findingCounts: findingCounts ?? new Map(), identities: new Map() };
  }
  return {
    findingCounts: findingCounts ?? new Map(),
    identities: parseCountTable(identities, where, shape),
  };
}

function readRenames(
  root: string,
  baseSha: string,
  headSha: string,
): ReadonlyMap<string, string> {
  const result = runGit(root, [
    "diff",
    "--find-renames",
    "--diff-filter=R",
    "--name-status",
    "--no-ext-diff",
    "--no-textconv",
    "--no-relative",
    "-z",
    baseSha,
    headSha,
    "--",
  ]);
  if (result.exitCode !== 0) {
    fail(
      `git diff --find-renames failed: ${result.stderr.trim() || `exit ${result.exitCode}`}. Repair: fetch ${baseSha} and ${headSha} with full history, then run this check again.`,
    );
  }
  const fields = result.stdout.split("\0");
  const renames = new Map<string, string>();
  for (let index = 0; index + 2 < fields.length; index += 3) {
    const [status, oldPath, newPath] = fields.slice(index, index + 3);
    if (status?.startsWith("R") && oldPath && newPath) {
      renames.set(oldPath, newPath);
    }
  }
  return renames;
}

function compareHealthSizes(
  options: Options,
  baseSha: string,
  headSha: string,
  renames: ReadonlyMap<string, string>,
): readonly string[] {
  const baseText = readCommittedWithFallback(
    options.root,
    options.base,
    HEALTH_FILE,
    "fallow-health-recorded-hits.json",
  );
  const headText = readCommittedFile(options.root, options.head, HEALTH_FILE);
  const baseHealth =
    baseText === undefined
      ? undefined
      : parseHealthHits(baseText, options.base);
  const headHealth =
    headText === undefined
      ? undefined
      : parseHealthHits(headText, options.head);
  const identities = sortedEntries(baseHealth?.identities)
    .filter(([, kinds]) => [...kinds.values()].some((entry) => entry.count > 0))
    .map(([identity]) => identity);
  const outputs =
    baseHealth === undefined || identities.length === 0
      ? undefined
      : (() => {
          const output = runFallowHealthAtBaseSettings(
            options,
            baseSha,
            headSha,
          );
          return {
            baseSha,
            headSha,
            baseOutput: output.base,
            headOutput: output.head,
            identities,
          };
        })();
  const growth = compareRecordedHealthGrowth({
    baseRevision: options.base,
    headRevision: options.head,
    baseHealth,
    headHealth,
    outputs,
    renames,
  });
  switch (growth.kind) {
    case "admitted":
      return [];
    case "refused":
      return growth.refusals;
    case "malformed":
      return fail(growth.message);
    default: {
      const unhandled: never = growth;
      return unhandled;
    }
  }
}

function compareFallowKeys(
  options: Options,
  renames: ReadonlyMap<string, string>,
): readonly string[] {
  const readSet = (revision: string, useLegacy: boolean) => ({
    deadCode: toCommittedText(
      readCommittedWithFallback(
        options.root,
        revision,
        DEAD_CODE_FILE,
        useLegacy ? "fallow-dead-code-recorded-hits.json" : undefined,
      ),
    ),
    dupes: toCommittedText(
      readCommittedWithFallback(
        options.root,
        revision,
        DUPES_FILE,
        useLegacy ? "fallow-duplicates-recorded-hits.json" : undefined,
      ),
    ),
    approvals: toCommittedText(
      readCommittedFile(options.root, revision, APPROVALS_FILE),
    ),
  });
  const result = compareRecordedHitKeys({
    renames,
    base: readSet(options.base, true),
    head: readSet(options.head, false),
  });
  if (result.kind === "admitted") return [];
  if (result.kind === "malformed") {
    fail(
      `${result.problems.join("; ")}. Repair: fix each reported JSON or field error above, then run this check again.`,
    );
  }
  const missingApprovalKeys: string[] = [];
  const messages: string[] = [];
  for (const refusal of result.refusals) {
    const file = refusal.file === "dead-code" ? DEAD_CODE_FILE : DUPES_FILE;
    switch (refusal.kind) {
      case "new-key":
        messages.push(
          `${file}: ${refusal.key} is new since ${options.base}. Repair: fix the finding; if the hit moved, check git diff --find-renames --diff-filter=R ${options.base} ${options.head} and re-key it by path substitution only; if it is new, add a Recorded-hit approval under "${refusal.file}" in ${APPROVALS_FILE} as "${refusal.key}": { "ticket": <number>, "reason": "<why>", "owner": "<who>" }, then run this check again.`,
        );
        break;
      case "missing-approvals-file":
        missingApprovalKeys.push(`${refusal.file}: ${refusal.key}`);
        break;
      case "orphan-approval":
        messages.push(
          `${APPROVALS_FILE}: ${refusal.file} approval "${refusal.key}" is an orphan because that key is not in the head recorded hits. Repair: remove "${refusal.key}" from ${APPROVALS_FILE}, then run this check again.`,
        );
        break;
      default: {
        const unhandled: never = refusal;
        return unhandled;
      }
    }
  }
  if (missingApprovalKeys.length > 0) {
    messages.push(
      `${APPROVALS_FILE} is absent while new recorded hits were added (${missingApprovalKeys.join(", ")}). Repair: add ${APPROVALS_FILE} with { "dead-code": {}, "dupes": {} } and a Recorded-hit approval ("<key>": { "ticket": <number>, "reason": "<why>", "owner": "<who>" }) for each key listed above, then run this check again.`,
    );
  }
  return messages;
}

function suppressionRefusalFor(
  file: string,
  rule: string,
  headEntry: HealthCountEntry,
  baseEntry: HealthCountEntry | undefined,
  options: Options,
): string | undefined {
  const baseCount = baseEntry?.count ?? 0;
  if (
    headEntry.count <= baseCount ||
    (headEntry.approved !== undefined &&
      headEntry.approved !== baseEntry?.approved)
  ) {
    return undefined;
  }
  const shrink =
    baseCount === 0
      ? "fix the lint error and remove the suppression"
      : `fix the lint error to shrink the count to ${baseCount} or fewer`;
  return `${ESLINT_FILE}: ${file} rule ${rule} suppression count grew from ${baseCount} at ${options.base} to ${headEntry.count} at ${options.head}. Repair: ${shrink}, or make a reviewed change that gives its entry in ${ESLINT_FILE} a new "approved" field naming the ticket or pull request and its reason, then run this check again.`;
}

function compareEslintSuppressions(
  options: Options,
  renames: ReadonlyMap<string, string>,
): readonly string[] {
  const headText = readCommittedFile(options.root, options.head, ESLINT_FILE);
  if (headText === undefined) return [];
  const load = (text: string, revision: string): CountTable =>
    parseCountTable(
      parseJson(text, `${ESLINT_FILE} at ${revision}`),
      `${ESLINT_FILE} at ${revision}`,
      '{ "<path>": { "<rule>": { count, approved? } } }',
    );
  const baseText = readCommittedWithFallback(
    options.root,
    options.base,
    ESLINT_FILE,
    "eslint-suppressions.json",
  );
  const baseTable =
    baseText === undefined ? undefined : load(baseText, options.base);
  const reverseRenames = new Map<string, string>(
    [...renames].map(([oldPath, newPath]) => [newPath, oldPath]),
  );
  return sortedEntries(load(headText, options.head)).flatMap(([file, rules]) =>
    sortedEntries(rules).flatMap(
      ([rule, headEntry]) =>
        suppressionRefusalFor(
          file,
          rule,
          headEntry,
          baseTable?.get(reverseRenames.get(file) ?? file)?.get(rule),
          options,
        ) ?? [],
    ),
  );
}

function parseArguments(
  args: readonly string[],
  defaultRoot: string,
): Options | undefined {
  if (args.length === 0 || args.length % 2 !== 0) return undefined;
  const flags = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const [flag = "", value = ""] = [args[index], args[index + 1]];
    if (
      !KNOWN_FLAGS.has(flag) ||
      flags.has(flag) ||
      value === "" ||
      value.startsWith("-")
    ) {
      return undefined;
    }
    flags.set(flag, value);
  }
  const base = flags.get("--base");
  if (base === undefined) return undefined;
  const root = resolve(flags.get("--root") ?? defaultRoot);
  return {
    base,
    head: flags.get("--head") ?? "HEAD",
    root,
    fallow: resolve(
      flags.get("--fallow") ?? join(root, "node_modules/.bin/fallow"),
    ),
  };
}

function main(args: readonly string[], defaultRoot: string): number {
  const options = parseArguments(args, defaultRoot);
  if (options === undefined) {
    process.stderr.write(
      "Usage: bun scripts/check-recorded-health-sizes.ts --base <revision> [--head <revision>] [--root <folder>] [--fallow <path>]. Repair: pass --base <revision>, then run this check again.\n",
    );
    return 2;
  }
  try {
    const baseSha = resolveCommit(options.root, options.base);
    const headSha = resolveCommit(options.root, options.head);
    const renames = readRenames(options.root, baseSha, headSha);
    const refusals = [
      ...compareFallowKeys(options, renames),
      ...compareHealthSizes(options, baseSha, headSha, renames),
      ...compareEslintSuppressions(options, renames),
    ];
    if (refusals.length === 0) return 0;
    process.stderr.write(`${refusals.join("\n")}\n`);
    return 1;
  } catch (error) {
    process.stderr.write(
      `check-recorded-health-sizes: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return 2;
  }
}

if (import.meta.main) {
  process.exitCode = main(process.argv.slice(2), process.cwd());
}
