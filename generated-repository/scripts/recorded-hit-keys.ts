export type CommittedText =
  | { readonly kind: "absent" }
  | { readonly kind: "present"; readonly text: string };
export type RecordedHitTexts = {
  readonly deadCode: CommittedText;
  readonly dupes: CommittedText;
  readonly approvals: CommittedText;
};
export type RecordedHitKind = "dead-code" | "dupes";
export type Refusal =
  | {
      readonly kind: "new-key";
      readonly file: RecordedHitKind;
      readonly key: string;
    }
  | {
      readonly kind: "orphan-approval";
      readonly file: RecordedHitKind;
      readonly key: string;
    }
  | {
      readonly kind: "missing-approvals-file";
      readonly file: RecordedHitKind;
      readonly key: string;
    };
export type RecordedHitKeyResult =
  | { readonly kind: "admitted" }
  | {
      readonly kind: "refused";
      readonly refusals: readonly [Refusal, ...Refusal[]];
    }
  | {
      readonly kind: "malformed";
      readonly problems: readonly [string, ...string[]];
    };

type RecordedHitKey = string & { readonly __brand: "RecordedHitKey" };
type RecordedHitApproval = {
  readonly ticket: number;
  readonly reason: string;
  readonly owner: string;
};
type ParsedApprovals = {
  readonly deadCode: ReadonlyMap<RecordedHitKey, RecordedHitApproval>;
  readonly dupes: ReadonlyMap<RecordedHitKey, RecordedHitApproval>;
};
type ParsedDupes = {
  readonly cloneGroups: readonly RecordedHitKey[];
  readonly cloneFingerprints: readonly RecordedHitKey[];
  readonly normalizedCloneFingerprints: readonly RecordedHitKey[];
};
type KeyOutcome =
  | { readonly kind: "admitted-by-base" }
  | { readonly kind: "admitted-by-approval" }
  | { readonly kind: "refused"; readonly refusal: Refusal }
  | { readonly kind: "orphan-approval"; readonly refusal: Refusal };

const DEAD_CODE_FILE = "recorded-hits/fallow-dead-code.json";
const DUPES_FILE = "recorded-hits/fallow-duplicates.json";
const APPROVALS_FILE = "recorded-hits/fallow-approvals.json";
const APPROVAL_FIELDS = new Set(["ticket", "reason", "owner"]);
const DUPES_FIELDS = new Set([
  "kind",
  "clone_groups",
  "clone_fingerprints",
  "normalized_clone_fingerprints",
]);

const byCodeUnit = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;
function isRecordedHitKey(value: string): value is RecordedHitKey {
  return value.length > 0;
}
function asOwnMap(value: unknown): ReadonlyMap<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return new Map<string, unknown>(Object.entries(value));
}

function parseJsonValue(
  text: string,
  where: string,
  problems: string[],
): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    problems.push(
      `${where} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

function parseStringArray(
  value: unknown,
  where: string,
  field: string,
  problems: string[],
): readonly RecordedHitKey[] {
  if (!Array.isArray(value)) {
    problems.push(`${where}: field "${field}" must be an array of strings`);
    return [];
  }
  const keys: RecordedHitKey[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !isRecordedHitKey(item)) {
      problems.push(
        `${where}: field "${field}" must contain only non-empty strings`,
      );
      return [];
    }
    keys.push(item);
  }
  return keys;
}

function parseDeadCode(
  source: CommittedText,
  label: string,
  problems: string[],
): readonly RecordedHitKey[] {
  if (source.kind === "absent") return [];
  const where = `${DEAD_CODE_FILE} (${label})`;
  const parsed = parseJsonValue(source.text, where, problems);
  if (parsed === undefined) return [];
  const own = asOwnMap(parsed);
  if (own === undefined || own.get("kind") !== "dead-code") {
    problems.push(`${where} must be a JSON object with "kind": "dead-code"`);
    return [];
  }
  const keys: RecordedHitKey[] = [];
  for (const [field, value] of own) {
    if (field === "kind") continue;
    if (field === "identity") {
      if (typeof value !== "string")
        problems.push(`${where}: field "identity" must be a string`);
      continue;
    }
    if (field === "analysis_identity") {
      if (asOwnMap(value) === undefined)
        problems.push(`${where}: field "analysis_identity" must be an object`);
      continue;
    }
    keys.push(...parseStringArray(value, where, field, problems));
  }
  return keys;
}

function parseDupes(
  source: CommittedText,
  label: string,
  problems: string[],
): ParsedDupes {
  const empty: ParsedDupes = {
    cloneGroups: [],
    cloneFingerprints: [],
    normalizedCloneFingerprints: [],
  };
  if (source.kind === "absent") return empty;
  const where = `${DUPES_FILE} (${label})`;
  const parsed = parseJsonValue(source.text, where, problems);
  if (parsed === undefined) return empty;
  const own = asOwnMap(parsed);
  if (own === undefined || own.get("kind") !== "dupes") {
    problems.push(`${where} must be a JSON object with "kind": "dupes"`);
    return empty;
  }
  for (const field of own.keys())
    if (!DUPES_FIELDS.has(field))
      problems.push(`${where}: unexpected field "${field}"`);
  const optionalList = (field: string): readonly RecordedHitKey[] => {
    const raw = own.get(field);
    return raw === undefined
      ? []
      : parseStringArray(raw, where, field, problems);
  };
  return {
    cloneGroups: parseStringArray(
      own.get("clone_groups"),
      where,
      "clone_groups",
      problems,
    ),
    cloneFingerprints: optionalList("clone_fingerprints"),
    normalizedCloneFingerprints: optionalList("normalized_clone_fingerprints"),
  };
}

function parseApprovalEntry(
  where: string,
  key: string,
  value: unknown,
  problems: string[],
): RecordedHitApproval | undefined {
  const own = asOwnMap(value);
  if (own === undefined) {
    problems.push(
      `${where}: approval for "${key}" must be an object with ticket, reason, and owner`,
    );
    return undefined;
  }
  let valid = true;
  for (const field of own.keys()) {
    if (!APPROVAL_FIELDS.has(field)) {
      problems.push(
        `${where}: approval for "${key}" has unexpected field "${field}"`,
      );
      valid = false;
    }
  }
  const ticket = own.get("ticket");
  if (
    typeof ticket !== "number" ||
    !Number.isSafeInteger(ticket) ||
    ticket <= 0
  ) {
    problems.push(
      `${where}: approval for "${key}" field "ticket" must be a positive integer`,
    );
    valid = false;
  }
  const reason = own.get("reason");
  if (typeof reason !== "string" || reason.trim() === "") {
    problems.push(
      `${where}: approval for "${key}" field "reason" must be a non-empty string`,
    );
    valid = false;
  }
  const owner = own.get("owner");
  if (typeof owner !== "string" || owner.trim() === "") {
    problems.push(
      `${where}: approval for "${key}" field "owner" must be a non-empty string`,
    );
    valid = false;
  }
  if (
    !valid ||
    typeof ticket !== "number" ||
    typeof reason !== "string" ||
    typeof owner !== "string"
  )
    return undefined;
  return { ticket, reason: reason.trim(), owner: owner.trim() };
}

function parseApprovalSection(
  where: string,
  section: RecordedHitKind,
  value: unknown,
  problems: string[],
): ReadonlyMap<RecordedHitKey, RecordedHitApproval> {
  const map = new Map<RecordedHitKey, RecordedHitApproval>();
  const own = asOwnMap(value);
  if (own === undefined) {
    problems.push(`${where}: field "${section}" must be a JSON object`);
    return map;
  }
  for (const [rawKey, entryValue] of own) {
    if (!isRecordedHitKey(rawKey)) {
      problems.push(`${where}: field "${section}" contains an empty key`);
      continue;
    }
    const entry = parseApprovalEntry(where, rawKey, entryValue, problems);
    if (entry !== undefined) map.set(rawKey, entry);
  }
  return map;
}

function parseApprovals(
  source: CommittedText,
  label: string,
  problems: string[],
): ParsedApprovals | undefined {
  if (source.kind === "absent") return undefined;
  const where = `${APPROVALS_FILE} (${label})`;
  const parsed = parseJsonValue(source.text, where, problems);
  if (parsed === undefined) return undefined;
  const own = asOwnMap(parsed);
  if (own === undefined) {
    problems.push(
      `${where} must be a JSON object with "dead-code" and "dupes" fields`,
    );
    return undefined;
  }
  for (const field of own.keys())
    if (field !== "dead-code" && field !== "dupes")
      problems.push(`${where}: unexpected top-level field "${field}"`);
  return {
    deadCode: parseApprovalSection(
      where,
      "dead-code",
      own.get("dead-code"),
      problems,
    ),
    dupes: parseApprovalSection(where, "dupes", own.get("dupes"), problems),
  };
}

function mapKeyPaths(
  key: RecordedHitKey,
  renames: ReadonlyMap<string, string>,
): RecordedHitKey {
  if (renames.size === 0) return key;
  const mapped = key.replace(/[^:|]+/g, (s) => renames.get(s) ?? s);
  return isRecordedHitKey(mapped) ? mapped : key;
}

function cloneGroupPathPair(
  group: RecordedHitKey,
  renames: ReadonlyMap<string, string>,
): RecordedHitKey {
  const pair = group
    .split("|")
    .map((part) => {
      const stripped = part.replace(/:\d+-\d+$/, "");
      return renames.get(stripped) ?? stripped;
    })
    .toSorted(byCodeUnit)
    .join("|");
  return isRecordedHitKey(pair) ? pair : group;
}

function countPairs(
  groups: readonly RecordedHitKey[],
  renames: ReadonlyMap<string, string>,
): ReadonlyMap<RecordedHitKey, number> {
  const counts = new Map<RecordedHitKey, number>();
  for (const group of groups) {
    const pair = cloneGroupPathPair(group, renames);
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  return counts;
}

function judgeHeadKey(
  file: RecordedHitKind,
  key: RecordedHitKey,
  admittedByBase: boolean,
  approvals: ReadonlyMap<RecordedHitKey, RecordedHitApproval> | undefined,
): KeyOutcome {
  if (admittedByBase) return { kind: "admitted-by-base" };
  if (approvals === undefined)
    return {
      kind: "refused",
      refusal: { kind: "missing-approvals-file", file, key },
    };
  if (approvals.has(key)) return { kind: "admitted-by-approval" };
  return { kind: "refused", refusal: { kind: "new-key", file, key } };
}

function collectOutcomes(
  outcomes: readonly KeyOutcome[],
  refusals: Refusal[],
): void {
  for (const outcome of outcomes) {
    switch (outcome.kind) {
      case "admitted-by-base":
      case "admitted-by-approval":
        break;
      case "refused":
      case "orphan-approval":
        refusals.push(outcome.refusal);
        break;
      default: {
        const unhandled: never = outcome;
        return unhandled;
      }
    }
  }
}

function collectOrphans(
  file: RecordedHitKind,
  approvals: ReadonlyMap<RecordedHitKey, RecordedHitApproval> | undefined,
  headKeys: ReadonlySet<RecordedHitKey>,
): readonly KeyOutcome[] {
  if (approvals === undefined) return [];
  const outcomes: KeyOutcome[] = [];
  for (const key of [...approvals.keys()].toSorted(byCodeUnit))
    if (!headKeys.has(key))
      outcomes.push({
        kind: "orphan-approval",
        refusal: { kind: "orphan-approval", file, key },
      });
  return outcomes;
}

function compareDeadCode(
  baseKeys: readonly RecordedHitKey[],
  headKeys: readonly RecordedHitKey[],
  renames: ReadonlyMap<string, string>,
  approvals: ReadonlyMap<RecordedHitKey, RecordedHitApproval> | undefined,
): readonly KeyOutcome[] {
  const mappedBase = new Set(baseKeys.map((key) => mapKeyPaths(key, renames)));
  const headSet = new Set(headKeys);
  return [
    ...[...headSet]
      .toSorted(byCodeUnit)
      .map((key) =>
        judgeHeadKey("dead-code", key, mappedBase.has(key), approvals),
      ),
    ...collectOrphans("dead-code", approvals, headSet),
  ];
}

function compareDupes(
  baseDupes: ParsedDupes,
  headDupes: ParsedDupes,
  renames: ReadonlyMap<string, string>,
  approvals: ReadonlyMap<RecordedHitKey, RecordedHitApproval> | undefined,
): readonly KeyOutcome[] {
  const basePairs = countPairs(baseDupes.cloneGroups, renames);
  const headPairs = countPairs(headDupes.cloneGroups, new Map());
  const baseFp = new Set(baseDupes.cloneFingerprints);
  const headFp = new Set(headDupes.cloneFingerprints);
  const baseNorm = new Set(baseDupes.normalizedCloneFingerprints);
  const headNorm = new Set(headDupes.normalizedCloneFingerprints);
  const outcomes: KeyOutcome[] = [
    ...[...headPairs.keys()]
      .toSorted(byCodeUnit)
      .map((pair) =>
        judgeHeadKey(
          "dupes",
          pair,
          (headPairs.get(pair) ?? 0) <= (basePairs.get(pair) ?? 0),
          approvals,
        ),
      ),
    ...[...headFp]
      .toSorted(byCodeUnit)
      .map((fp) => judgeHeadKey("dupes", fp, baseFp.has(fp), approvals)),
    ...[...headNorm]
      .toSorted(byCodeUnit)
      .map((fp) => judgeHeadKey("dupes", fp, baseNorm.has(fp), approvals)),
    ...collectOrphans(
      "dupes",
      approvals,
      new Set<RecordedHitKey>([...headPairs.keys(), ...headFp, ...headNorm]),
    ),
  ];
  return outcomes;
}

export function compareRecordedHitKeys(options: {
  readonly renames: ReadonlyMap<string, string>;
  readonly base: RecordedHitTexts;
  readonly head: RecordedHitTexts;
}): RecordedHitKeyResult {
  const problems: string[] = [];
  const baseDeadCode = parseDeadCode(options.base.deadCode, "base", problems);
  const headDeadCode = parseDeadCode(options.head.deadCode, "head", problems);
  const baseDupes = parseDupes(options.base.dupes, "base", problems);
  const headDupes = parseDupes(options.head.dupes, "head", problems);
  parseApprovals(options.base.approvals, "base", problems);
  const headApprovals = parseApprovals(
    options.head.approvals,
    "head",
    problems,
  );

  const [firstProblem, ...restProblems] = problems;
  if (firstProblem !== undefined)
    return { kind: "malformed", problems: [firstProblem, ...restProblems] };

  const refusals: Refusal[] = [];
  collectOutcomes(
    compareDeadCode(
      baseDeadCode,
      headDeadCode,
      options.renames,
      headApprovals?.deadCode,
    ),
    refusals,
  );
  collectOutcomes(
    compareDupes(baseDupes, headDupes, options.renames, headApprovals?.dupes),
    refusals,
  );
  const [firstRefusal, ...restRefusals] = refusals;
  if (firstRefusal !== undefined)
    return { kind: "refused", refusals: [firstRefusal, ...restRefusals] };
  return { kind: "admitted" };
}
