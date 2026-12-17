const JSON_TOKEN =
  /("(?:[^"\\]|\\.)*")((?:\s|\/\/[^\r\n]*(?=[\r\n])|\/\*(?:[^*]|\*(?!\/))*\*\/)*:)?|\/\/.*|\/\*[\s\S]*?\*\/|[[\]{}]/g;
const CONFLICT_HUNK =
  /^<{7} ours\r?\n([\s\S]*?)(?:^\|{7} old\r?\n[\s\S]*?)?^={7}\r?\n([\s\S]*?)^>{7} new(?:\r?\n|$)/gm;

const PLAIN_MEMBER_NAME = /^[^\s.[\]"\\\p{Cc}]+$/u;

export function keyPath(objectPath: string, key: string): string {
  return PLAIN_MEMBER_NAME.test(key)
    ? `${objectPath}.${key}`
    : `${objectPath}[${JSON.stringify(key)}]`;
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function decodeUtf8IfValid(bytes: Uint8Array): string | undefined {
  try {
    return STRICT_UTF8.decode(bytes);
  } catch {
    return undefined;
  }
}

function decodedMemberName(quotedName: string): string {
  try {
    return String(JSON.parse(quotedName));
  } catch {
    return quotedName;
  }
}

function repeatsMember(text: string): boolean {
  const scopes: Set<string>[] = [];
  for (const [token, quotedName, colon] of text.matchAll(JSON_TOKEN)) {
    const names = scopes.at(-1);
    if (quotedName !== undefined && colon !== undefined) {
      const name = decodedMemberName(quotedName);
      if (names?.has(name)) {
        return true;
      }
      names?.add(name);
    } else if (token === "{" || token === "[") {
      scopes.push(new Set());
    } else if (token === "}" || token === "]") {
      scopes.pop();
    }
  }
  return false;
}

const MARKER_LINE = /^(?:<{7}|\|{7}|={7}|>{7})(?:[ \r\n]|$)/m;

function oursAndNextText(
  markedText: string,
): readonly [ours: string, next: string] {
  return [
    markedText.replace(CONFLICT_HUNK, "$1"),
    markedText.replace(CONFLICT_HUNK, "$2"),
  ];
}

export function mergeDuplicatesMember(mergedText: string): boolean {
  return oursAndNextText(mergedText).some(repeatsMember);
}

type MarkedKeys =
  | { readonly kind: "named"; readonly names: readonly (readonly string[])[] }
  | { readonly kind: "unnamed" };

interface ScanScope {
  readonly owners: (string | undefined)[];
  memberName: string | undefined;
}

function scanTokens(scope: ScanScope, text: string): void {
  for (const [token, quotedName, colon] of text.matchAll(JSON_TOKEN)) {
    if (quotedName !== undefined && colon !== undefined) {
      scope.memberName = decodedMemberName(quotedName);
    } else if (token === "{" || token === "[") {
      scope.owners.push(scope.memberName);
      scope.memberName = undefined;
    } else if (token === "}" || token === "]") {
      scope.owners.pop();
      scope.memberName = undefined;
    }
  }
}

function blockNames(
  owners: readonly (string | undefined)[],
  sides: readonly string[],
): readonly string[] | undefined {
  const parents = owners.slice(1);
  if (parents.some((owner) => owner === undefined)) return undefined;
  const named = parents.filter((owner) => owner !== undefined);
  for (const side of sides) {
    const first = side.matchAll(JSON_TOKEN).next();
    if (first.done === true) continue;
    const [, quotedName, colon] = first.value;
    return quotedName !== undefined && colon !== undefined
      ? [...named, decodedMemberName(quotedName)]
      : named;
  }
  return undefined;
}

function markedKeyNames(markedText: string): MarkedKeys {
  const scope: ScanScope = { owners: [], memberName: undefined };
  const names: (readonly string[])[] = [];
  let scanned = 0;
  for (const block of markedText.matchAll(CONFLICT_HUNK)) {
    const [whole, ours = "", next = ""] = block;
    const before = markedText.slice(scanned, block.index);
    if ([before, ours, next].some((text) => MARKER_LINE.test(text))) {
      return { kind: "unnamed" };
    }
    scanTokens(scope, before);
    const blockName = blockNames(scope.owners, [ours, next]);
    if (blockName === undefined) return { kind: "unnamed" };
    names.push(blockName);
    scanTokens(scope, ours);
    scanned = block.index + whole.length;
  }
  if (MARKER_LINE.test(markedText.slice(scanned))) return { kind: "unnamed" };
  return { kind: "named", names };
}

export function markedKeyConflicts<Conflict extends { readonly path: string }>(
  markedText: string,
  conflicts: readonly Conflict[],
): readonly Conflict[] {
  const marked = markedKeyNames(markedText);
  if (marked.kind === "unnamed") return conflicts;
  const paths = new Set(
    marked.names.map((names) => names.reduce(keyPath, "$")),
  );
  return Object.freeze(
    conflicts.filter((conflict) => paths.has(conflict.path)),
  );
}

export type ParsedJsonValue =
  | null
  | boolean
  | number
  | string
  | readonly ParsedJsonValue[]
  | { readonly [key: string]: ParsedJsonValue };

export function toJsonValue(value: unknown): ParsedJsonValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  )
    return value;
  if (Array.isArray(value)) return value.map((item) => toJsonValue(item));
  if (typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, toJsonValue(entry)]),
    );
  throw new TypeError(`Unsupported JSON value type: ${typeof value}`);
}
