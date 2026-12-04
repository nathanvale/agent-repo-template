import { readFileSync } from "node:fs";

const registryTimeoutMilliseconds = 15_000;
const maxRegistryConcurrency = 6;
const npmRegistryBase = "https://registry.npmjs.org";

export type PackageTimesResult =
  | { readonly ok: true; readonly times: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly detail: string };

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asPlainObject(value: unknown): object | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return null;
  return value;
}

function extractStringRecord(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  const record = asPlainObject(value);
  if (record === null) return result;
  for (const [key, item] of Object.entries(record)) {
    if (typeof item === "string") result[key] = item;
  }
  return result;
}

function parseRecordedEntry(name: string, entry: unknown): PackageTimesResult {
  const record = asPlainObject(entry);
  if (record === null)
    return {
      ok: false,
      detail: `recorded publish-times entry for ${name} must be an object.`,
    };
  const errorField: unknown = Object.hasOwn(record, "error")
    ? Reflect.get(record, "error")
    : undefined;
  if (typeof errorField === "string")
    return { ok: false, detail: `${name}: ${errorField}` };
  return { ok: true, times: extractStringRecord(record) };
}

function allFailed(
  names: readonly string[],
  detail: string,
): ReadonlyMap<string, PackageTimesResult> {
  const failure: PackageTimesResult = { ok: false, detail };
  return new Map(names.map((name) => [name, failure]));
}

function lookupRecordedPackageTimes(
  filePath: string,
  names: readonly string[],
): ReadonlyMap<string, PackageTimesResult> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    return allFailed(
      names,
      `recorded publish-times file ${filePath} could not be read: ${describe(error)}`,
    );
  }
  const record = asPlainObject(parsed);
  if (record === null)
    return allFailed(
      names,
      `recorded publish-times file ${filePath} must hold a JSON object.`,
    );
  const results = new Map<string, PackageTimesResult>();
  for (const name of names) {
    if (!Object.hasOwn(record, name)) {
      results.set(name, { ok: true, times: {} });
      continue;
    }
    results.set(name, parseRecordedEntry(name, Reflect.get(record, name)));
  }
  return results;
}

function parseNpmRegistryBody(name: string, body: unknown): PackageTimesResult {
  const record = asPlainObject(body);
  if (record === null)
    return {
      ok: false,
      detail: `npm registry returned a non-object response for ${name}`,
    };
  const timeField: unknown = Object.hasOwn(record, "time")
    ? Reflect.get(record, "time")
    : undefined;
  if (asPlainObject(timeField) === null)
    return {
      ok: false,
      detail: `npm registry response for ${name} has no time map`,
    };
  return { ok: true, times: extractStringRecord(timeField) };
}

async function fetchNpmPackageTimes(name: string): Promise<PackageTimesResult> {
  const url = `${npmRegistryBase}/${encodeURIComponent(name)}`;
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(registryTimeoutMilliseconds),
    });
    if (!response.ok)
      return {
        ok: false,
        detail: `npm registry returned HTTP ${String(response.status)} for ${name}`,
      };
    const body: unknown = await response.json();
    return parseNpmRegistryBody(name, body);
  } catch (error) {
    return {
      ok: false,
      detail: `npm registry lookup for ${name} failed: ${describe(error)}`,
    };
  }
}

export async function lookupPackageTimes(
  names: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
): Promise<ReadonlyMap<string, PackageTimesResult>> {
  const recordedPath = environment.RELEASE_AGE_WAIT_TIMES_FILE;
  if (recordedPath !== undefined && recordedPath.trim() !== "")
    return lookupRecordedPackageTimes(recordedPath, names);

  const results = new Map<string, PackageTimesResult>();
  let cursor = 0;
  const workerCount = Math.min(maxRegistryConcurrency, names.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < names.length) {
      const index = cursor;
      cursor += 1;
      const name = names[index];
      if (name === undefined) continue;
      results.set(name, await fetchNpmPackageTimes(name));
    }
  });
  await Promise.all(workers);
  return results;
}
