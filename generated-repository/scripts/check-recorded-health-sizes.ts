import { join, resolve } from "node:path";
import {
  runFallowHealthAtBaseSettings,
  runGit,
} from "./fallow-health-at-base-settings.ts";
import {
  type CommittedText,
  compareRecordedHitKeys,
} from "./recorded-hit-keys.ts";

type Options = { base: string; head: string; root: string; fallow: string };
type CountEntry = { count: number; approved: string | undefined };
type CountTable = Map<string, Map<string, CountEntry>>;
type Metric = { lineCount: number; cyclomatic: number; cognitive: number };
type HealthData = {
  options: Options;
  baseHealth: CountTable;
  headHealth: CountTable | undefined;
  baseMetrics: ReadonlyMap<string, Metric[]>;
  headMetrics: ReadonlyMap<string, Metric[]>;
  renames: ReadonlyMap<string, string>;
};

const DEAD_CODE_FILE = "recorded-hits/fallow-dead-code.json";
const DUPES_FILE = "recorded-hits/fallow-duplicates.json";
const APPROVALS_FILE = "recorded-hits/fallow-approvals.json";
const HEALTH_FILE = "recorded-hits/fallow-health.json";
const ESLINT_FILE = "recorded-hits/eslint-suppressions.json";
const HEALTH_KEYS =
  "kind finding_counts identity_finding_counts runtime_coverage_findings target_keys approved file_lines_categories".split(
    " ",
  );
const KNOWN_FLAGS = new Set(["--base", "--head", "--root", "--fallow"]);

const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const entriesOf = <T>(m: ReadonlyMap<string, T> | undefined) =>
  [...(m ?? [])].toSorted(([a], [b]) => byCode(a, b));
function fail(msg: string): never {
  throw new Error(msg);
}
function refuseShape(w: string, s: string): never {
  fail(`${w} is not ${s}. Repair: restore it.`);
}
function badField(rev: string, k: string): never {
  fail(`fallow health@${rev} invalid "${k}".`);
}
const splitId = (id: string): readonly [string, string] => {
  const i = id.indexOf("\0");
  return i === -1 ? [id, ""] : [id.slice(0, i), id.slice(i + 1)];
};
function resolveCommit(root: string, rev: string) {
  const r = runGit(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `${rev}^{commit}`,
  ]);
  return r.exitCode === 0
    ? r.stdout.trim()
    : fail(`git cannot resolve ${rev}: ${r.stderr.trim() || r.exitCode}.`);
}

function readCommittedFile(root: string, rev: string, file: string) {
  const listed = runGit(root, ["ls-tree", rev, "--", file]);
  if (listed.exitCode === 0 && listed.stdout === "") return undefined;
  const shown = runGit(root, ["show", `${rev}:${file}`]);
  if (listed.exitCode !== 0 || shown.exitCode !== 0) {
    const reason = [listed.stderr.trim(), shown.stderr.trim()]
      .filter(Boolean)
      .join(" ");
    fail(
      `git cannot read ${file} at ${rev}: ${reason || `exit ${shown.exitCode}`}. Repair: run git fsck, or fetch ${rev} with full history, then run this check again.`,
    );
  }
  return shown.stdout;
}

const readFile = (root: string, rev: string, file: string, old?: string) =>
  readCommittedFile(root, rev, file) ??
  (old ? readCommittedFile(root, rev, old) : undefined);

function asOwnMap(v: unknown, where: string, shape: string, keys?: string[]) {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    return refuseShape(where, shape);
  const own = new Map<string, unknown>(Object.entries(v));
  if (keys && [...own.keys()].some((k) => !keys.includes(k)))
    return refuseShape(where, shape);
  return own;
}

function parseJson(text: string, where: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    fail(
      `${where} invalid JSON: ${e instanceof Error ? e.message : String(e)}. Repair: fix JSON.`,
    );
  }
}

function parseCountEntry(value: unknown, where: string, shape: string) {
  const own = asOwnMap(value, where, shape, ["count", "approved"]);
  const count = own.get("count");
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
    return refuseShape(where, shape);
  const approved = own.get("approved");
  if (approved !== undefined && typeof approved !== "string")
    return refuseShape(where, shape);
  return { count, approved: approved?.trim() || undefined };
}

function parseCountTable(
  value: unknown,
  where: string,
  shape: string,
): CountTable {
  const table: CountTable = new Map();
  for (const [k, v] of asOwnMap(value, where, shape))
    table.set(
      k,
      new Map(
        [...asOwnMap(v, where, shape)].map(([kind, rec]) => [
          kind,
          parseCountEntry(rec, where, shape),
        ]),
      ),
    );
  return table;
}

function parseHealthHits(
  text: string,
  rev: string,
): { findingCounts: CountTable; identities: CountTable } {
  const where = `${HEALTH_FILE}@${rev}`;
  const s = `{ ${HEALTH_KEYS.map((k) => (/approved|file_lines/.test(k) ? `${k}?` : k)).join(", ")} }`;
  const own = asOwnMap(parseJson(text, where), where, s, HEALTH_KEYS);
  if (own.get("kind") !== "health") return refuseShape(where, s);
  const counts = own.get("finding_counts");
  const findingCounts =
    counts === undefined ? undefined : parseCountTable(counts, where, s);
  for (const f of ["runtime_coverage_findings", "target_keys"]) {
    const l = own.get(f);
    if (!Array.isArray(l) || l.some((i) => typeof i !== "string"))
      return refuseShape(where, s);
  }
  const empty: CountTable = new Map();
  const identities = own.get("identity_finding_counts");
  if (identities === undefined) {
    if (findingCounts !== undefined && findingCounts.size > 0)
      return refuseShape(where, s);
    return { findingCounts: findingCounts ?? empty, identities: empty };
  }
  return {
    findingCounts: findingCounts ?? empty,
    identities: parseCountTable(identities, where, s),
  };
}

function parseFallowFindings(stdout: string, rev: string) {
  const where = `fallow health at ${rev}`;
  const num = (m: Map<string, unknown>, k: string) => {
    const v = m.get(k);
    return typeof v === "number" && Number.isFinite(v) && v >= 0
      ? v
      : badField(rev, k);
  };
  const str = (m: Map<string, unknown>, k: string) => {
    const v = m.get(k);
    return typeof v === "string" && v ? v : badField(rev, k);
  };
  const root = asOwnMap(parseJson(stdout, where), where, "{ findings }");
  const findings = root.get("findings");
  const overrides = root.get("threshold_overrides");
  if (!Array.isArray(findings)) return badField(rev, "findings");
  if (overrides !== undefined && !Array.isArray(overrides))
    return badField(rev, "threshold_overrides");
  const byId = new Map<string, Metric[]>();
  const rows: [string, Map<string, unknown>][] = findings.map((x) => {
    const m = asOwnMap(x, where, "finding");
    return [`${str(m, "path")}\0${str(m, "name")}`, m];
  });
  for (const x of overrides ?? []) {
    const m = asOwnMap(x, where, "override");
    if (m.get("status") === "active")
      rows.push([
        `${str(m, "path")}\0${str(m, "function")}`,
        asOwnMap(m.get("metrics"), where, "metrics"),
      ]);
  }
  for (const [k, m] of rows)
    byId.set(k, [
      ...(byId.get(k) ?? []),
      {
        lineCount: num(m, "line_count"),
        cyclomatic: num(m, "cyclomatic"),
        cognitive: num(m, "cognitive"),
      },
    ]);
  return byId;
}

function hasNewHealthApproval(
  baseKinds: ReadonlyMap<string, CountEntry> | undefined,
  headKinds: ReadonlyMap<string, CountEntry> | undefined,
) {
  if (headKinds === undefined) return false;
  const held = new Set<string>();
  for (const entry of baseKinds?.values() ?? [])
    if (entry.approved !== undefined) held.add(entry.approved);
  for (const entry of headKinds.values())
    if (entry.approved !== undefined && !held.has(entry.approved)) return true;
  return false;
}

function grownMetricsFor(
  name: string,
  base: readonly Metric[],
  head: readonly Metric[],
) {
  const checks: readonly [string, (m: Metric) => number][] =
    name === "<file>"
      ? [["file lines", (m) => m.lineCount]]
      : [
          ["function lines", (m) => m.lineCount],
          ["cyclomatic complexity", (m) => m.cyclomatic],
          ["cognitive complexity", (m) => m.cognitive],
        ];
  return checks.flatMap(([label, read]) => {
    const b = base.map(read).toSorted((x, y) => y - x);
    const h = head.map(read).toSorted((x, y) => y - x);
    for (let i = 0; i < h.length; i += 1) {
      const a = h[i];
      if (a !== undefined && a > (b[i] ?? 0))
        return [`${label} ${b[i] ?? 0} to ${a}`];
    }
    return [];
  });
}

function readRenames(root: string, baseSha: string, headSha: string) {
  const r = runGit(root, [
    ..."diff --find-renames --diff-filter=R --name-status --no-ext-diff --no-textconv --no-relative -z".split(
      " ",
    ),
    baseSha,
    headSha,
    "--",
  ]);
  if (r.exitCode !== 0)
    fail(`git diff failed: ${r.stderr.trim() || r.exitCode}.`);
  const f = r.stdout.split("\0");
  const out = new Map<string, string>();
  for (let i = 0; i + 2 < f.length; i += 3) {
    const o = f[i + 1];
    const n = f[i + 2];
    if (f[i]?.startsWith("R") && o && n) out.set(o, n);
  }
  return out;
}

function findReplacedFunctionGrowth(
  identity: string,
  name: string,
  baseList: readonly Metric[],
  data: HealthData,
) {
  if (name === "<file>" || !name) return undefined;
  for (const [otherId, otherHead] of entriesOf(data.headMetrics)) {
    if (!otherId.endsWith(`\0${name}`)) continue;
    if (otherHead.length <= (data.baseMetrics.get(otherId)?.length ?? 0))
      continue;
    const grown = grownMetricsFor(name, baseList, otherHead);
    if (
      !grown.length ||
      [otherId, identity].some((id) =>
        hasNewHealthApproval(
          data.baseHealth.get(identity),
          data.headHealth?.get(id),
        ),
      )
    )
      continue;
    return { otherPath: splitId(otherId)[0], grown };
  }
  return undefined;
}

function healthRefusalFor(identity: string, data: HealthData) {
  const [path, name] = splitId(identity);
  const headPath = data.renames.get(path) ?? path;
  const headIdentity = `${headPath}\0${name}`;
  const baseList = data.baseMetrics.get(identity) ?? [];
  const headList = data.headMetrics.get(headIdentity);
  if (!headList?.length) {
    const replaced = findReplacedFunctionGrowth(identity, name, baseList, data);
    if (replaced === undefined) return undefined;
    return `${HEALTH_FILE}: ${path} function ${name} was replaced by a larger function ${name} in ${replaced.otherPath} from ${data.options.base} to ${data.options.head}: ${replaced.grown.join(", ")}. Repair: shrink ${name} in ${replaced.otherPath}, or make a reviewed change that gives its entry in ${HEALTH_FILE} a new "approved" field naming the ticket or pull request and its reason.`;
  }
  const grown = grownMetricsFor(name, baseList, headList);
  const ids = headIdentity === identity ? [identity] : [headIdentity, identity];
  if (
    !grown.length ||
    ids.some((id) =>
      hasNewHealthApproval(
        data.baseHealth.get(identity),
        data.headHealth?.get(id),
      ),
    )
  )
    return undefined;
  return `${HEALTH_FILE}: ${path} ${name === "<file>" ? "(<file>)" : `function ${name}`}${headPath === path ? "" : ` (renamed to ${headPath})`} grew ${data.options.base}..${data.options.head}: ${grown.join(", ")}. Repair: shrink ${name === "<file>" ? headPath : name}, or add "approved".`;
}

function checkHealthTable(
  sec: string,
  baseT: CountTable | undefined,
  headT: CountTable,
  mapK: (k: string) => string,
  base: string,
) {
  const mapped: CountTable = new Map(
    [...(baseT ?? [])].map(([k, v]) => [mapK(k), v]),
  );
  return entriesOf(headT).flatMap(([key, kinds]) =>
    entriesOf(kinds).flatMap(([kind, h]) => {
      const b = mapped.get(key)?.get(kind) ?? baseT?.get(key)?.get(kind);
      return (b && h.count <= b.count) ||
        (h.approved && h.approved !== b?.approved)
        ? []
        : [
            `${HEALTH_FILE}: ${sec} ${key.replace("\0", " ")} ${kind} ${b ? `grew ${b.count} to ${h.count}` : `is new since ${base}`}. Repair: fix, re-key, or add "approved".`,
          ];
    }),
  );
}

function compareHealthSizes(
  o: Options,
  baseSha: string,
  headSha: string,
  renames: ReadonlyMap<string, string>,
) {
  const bText = readFile(
    o.root,
    o.base,
    HEALTH_FILE,
    "fallow-health-recorded-hits.json",
  );
  const hText = readCommittedFile(o.root, o.head, HEALTH_FILE);
  const baseH = bText ? parseHealthHits(bText, o.base) : undefined;
  const headH = hText ? parseHealthHits(hText, o.head) : undefined;
  const mapP = (p: string) => renames.get(p) ?? p;
  const keyRefusals = headH
    ? [
        ...checkHealthTable(
          "finding_counts",
          baseH?.findingCounts,
          headH.findingCounts,
          mapP,
          o.base,
        ),
        ...checkHealthTable(
          "identity_finding_counts",
          baseH?.identities,
          headH.identities,
          (id) => `${mapP(splitId(id)[0])}\0${splitId(id)[1]}`,
          o.base,
        ),
      ]
    : [];
  const ids = entriesOf(baseH?.identities)
    .filter(([, k]) => [...k.values()].some((e) => e.count > 0))
    .map(([id]) => id);
  if (!baseH || !ids.length) return keyRefusals;
  const out = runFallowHealthAtBaseSettings(o, baseSha, headSha);
  const data: HealthData = {
    options: o,
    baseHealth: baseH.identities,
    headHealth: headH?.identities,
    baseMetrics: parseFallowFindings(out.base, baseSha),
    headMetrics: parseFallowFindings(out.head, headSha),
    renames,
  };
  return [
    ...keyRefusals,
    ...ids.flatMap((id) => healthRefusalFor(id, data) ?? []),
  ];
}

function compareFallowKeys(o: Options, renames: ReadonlyMap<string, string>) {
  const t = (rev: string, file: string, old?: string): CommittedText => {
    const raw = readFile(o.root, rev, file, old);
    return raw === undefined
      ? { kind: "absent" }
      : { kind: "present", text: raw };
  };
  const r = compareRecordedHitKeys({
    renames,
    base: {
      deadCode: t(
        o.base,
        DEAD_CODE_FILE,
        "fallow-dead-code-recorded-hits.json",
      ),
      dupes: t(o.base, DUPES_FILE, "fallow-duplicates-recorded-hits.json"),
      approvals: t(o.base, APPROVALS_FILE),
    },
    head: {
      deadCode: t(o.head, DEAD_CODE_FILE),
      dupes: t(o.head, DUPES_FILE),
      approvals: t(o.head, APPROVALS_FILE),
    },
  });
  if (r.kind === "admitted") return [];
  if (r.kind === "malformed")
    fail(`${r.problems.join("; ")}. Repair: fix JSON.`);
  return r.refusals.map((ref) => {
    const f = ref.file === "dead-code" ? DEAD_CODE_FILE : DUPES_FILE;
    switch (ref.kind) {
      case "new-key":
        return `${f}: ${ref.key} is new since ${o.base}. Repair: fix, re-key, or approve.`;
      case "missing-approvals-file":
        return `${f}: ${ref.key} is new (${APPROVALS_FILE} absent). Repair: add ${APPROVALS_FILE}.`;
      case "orphan-approval":
        return `${APPROVALS_FILE}: ${ref.file} "${ref.key}" is orphan. Repair: remove it.`;
      default: {
        const u: never = ref;
        return u;
      }
    }
  });
}

function suppressionRefusalFor(
  file: string,
  rule: string,
  headEntry: CountEntry,
  baseEntry: CountEntry | undefined,
  o: Options,
) {
  const baseCount = baseEntry?.count ?? 0;
  if (
    headEntry.count <= baseCount ||
    (headEntry.approved !== undefined &&
      headEntry.approved !== baseEntry?.approved)
  )
    return undefined;
  return `${ESLINT_FILE}: ${file} rule ${rule} suppression count grew from ${baseCount} at ${o.base} to ${headEntry.count} at ${o.head}. Repair: ${baseCount ? `shrink to ${baseCount}` : "remove it"} or add "approved".`;
}

function compareEslintSuppressions(
  o: Options,
  renames: ReadonlyMap<string, string>,
) {
  const hText = readCommittedFile(o.root, o.head, ESLINT_FILE);
  if (hText === undefined) return [];
  const load = (t: string, rev: string) =>
    parseCountTable(
      parseJson(t, `${ESLINT_FILE}@${rev}`),
      `${ESLINT_FILE}@${rev}`,
      "suppressions",
    );
  const bText = readFile(
    o.root,
    o.base,
    ESLINT_FILE,
    "eslint-suppressions.json",
  );
  const baseT = bText ? load(bText, o.base) : undefined;
  const rev = new Map([...renames].map(([oldP, newP]) => [newP, oldP]));
  return entriesOf(load(hText, o.head)).flatMap(([file, rules]) =>
    entriesOf(rules).flatMap(
      ([rule, h]) =>
        suppressionRefusalFor(
          file,
          rule,
          h,
          baseT?.get(rev.get(file) ?? file)?.get(rule),
          o,
        ) ?? [],
    ),
  );
}

function main(args: readonly string[], defaultRoot: string): number {
  const f = new Map<string, string>();
  for (let i = 0; args.length % 2 === 0 && i < args.length; i += 2) {
    const [flag = "", val = ""] = [args[i], args[i + 1]];
    if (!KNOWN_FLAGS.has(flag) || f.has(flag) || !val || val.startsWith("-")) {
      f.clear();
      break;
    }
    f.set(flag, val);
  }
  const base = f.get("--base");
  if (!base) {
    process.stderr.write("Usage: --base <rev>\n");
    return 2;
  }
  const root = resolve(f.get("--root") ?? defaultRoot);
  const o: Options = {
    base,
    head: f.get("--head") ?? "HEAD",
    root,
    fallow: resolve(
      f.get("--fallow") ?? join(root, "node_modules/.bin/fallow"),
    ),
  };
  try {
    const baseSha = resolveCommit(o.root, o.base);
    const headSha = resolveCommit(o.root, o.head);
    const renames = readRenames(o.root, baseSha, headSha);
    const refusals = [
      ...compareFallowKeys(o, renames),
      ...compareHealthSizes(o, baseSha, headSha, renames),
      ...compareEslintSuppressions(o, renames),
    ];
    if (refusals.length) process.stderr.write(`${refusals.join("\n")}\n`);
    return refusals.length ? 1 : 0;
  } catch (e) {
    process.stderr.write(
      `check-recorded-health-sizes: ${e instanceof Error ? e.message : String(e)}\n`,
    );
    return 2;
  }
}

if (import.meta.main)
  process.exitCode = main(process.argv.slice(2), process.cwd());
