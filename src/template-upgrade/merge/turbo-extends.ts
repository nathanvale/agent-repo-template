import type { JsonValue } from "./json-merge.ts";

const TURBO_EXTENDS = "$TURBO_EXTENDS$";

function startsWithTurboExtends(
  value: JsonValue | undefined,
): value is readonly JsonValue[] {
  return Array.isArray(value) && value[0] === TURBO_EXTENDS;
}

function keysOf(value: JsonValue | undefined): ReadonlySet<string> {
  return new Set(
    Array.isArray(value) ? value.map((item) => JSON.stringify(item)) : [],
  );
}

export function mergeTurboExtendsArray(
  base: JsonValue | undefined,
  ours: JsonValue | undefined,
  next: JsonValue | undefined,
): readonly JsonValue[] | undefined {
  if (!startsWithTurboExtends(ours) || !startsWithTurboExtends(next)) {
    return undefined;
  }
  const baseKeys = keysOf(base);
  const oursKeys = keysOf(ours);
  const nextKeys = keysOf(next);
  const kept = ours.filter((item) => {
    const key = JSON.stringify(item);
    return !baseKeys.has(key) || nextKeys.has(key);
  });
  const added = next.filter((item) => {
    const key = JSON.stringify(item);
    return !baseKeys.has(key) && !oursKeys.has(key);
  });
  return [...kept, ...added];
}
