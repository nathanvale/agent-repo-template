import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const faultRecordsFolder = "tests/planted-faults/fault-records";
const legacyFaultRecordsPath = "tests/planted-faults/fault-records.json";
export const patchFolder = "tests/planted-faults/patches";

export type FaultId = string & { readonly __brand: "FaultId" };

export function isFaultId(value: unknown): value is FaultId {
  return (
    typeof value === "string" &&
    value !== "" &&
    !value.includes("/") &&
    !value.includes("\\") &&
    value !== "." &&
    value !== ".."
  );
}

export type Fault = {
  readonly id: FaultId;
  readonly patch: string;
  readonly testFile: string;
  readonly title: string;
  readonly source: string;
  readonly removesBound?: true;
};

export type RecordFileListing = {
  readonly exists: (path: string) => boolean;
  readonly listFolder: (folder: string) => readonly string[];
  readonly readText: (path: string) => string;
};

export type ReadRecordsResult =
  | { readonly kind: "records"; readonly records: readonly Fault[] }
  | {
      readonly kind: "refused";
      readonly file: string;
      readonly message: string;
    };

export type RecordPatchIntegrityResult =
  | { readonly kind: "ok" }
  | { readonly kind: "refused"; readonly problems: readonly string[] };

const defaultListing: RecordFileListing = {
  exists: (path) => existsSync(path),
  listFolder: (folder) => readdirSync(folder),
  readText: (path) => readFileSync(path, "utf8"),
};

const repairFor: { readonly [name in keyof Fault]: string } = {
  id: "name it <fix short sha>-<source file name>.",
  patch: `name the planted fault's patch under ${patchFolder}.`,
  testFile: "name a test file relative to the repository root.",
  title:
    "name the bun test -t pattern that selects the test that kills the planted fault.",
  source: "name it <fix short sha> <fix subject>.",
  removesBound:
    "write true for a fault whose only symptom is a timeout, or leave it out.",
};

export function recordFilePath(id: FaultId): string {
  return `${faultRecordsFolder}/${id}.json`;
}

const byCodeUnit = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

type StringFaultField = Exclude<keyof Fault, "id" | "removesBound">;

const requiredStringFields: readonly StringFaultField[] = [
  "patch",
  "testFile",
  "title",
  "source",
];

function readRequiredStrings(
  own: ReadonlyMap<string, unknown>,
  where: string,
):
  | {
      readonly kind: "ok";
      readonly fields: { readonly [K in StringFaultField]: string };
    }
  | { readonly kind: "refused"; readonly message: string } {
  const values: Partial<Record<StringFaultField, string>> = {};
  for (const name of requiredStringFields) {
    const value = own.get(name);
    if (typeof value !== "string" || value === "")
      return {
        kind: "refused",
        message: `${where} needs a non-empty string ${name}. Repair: ${repairFor[name]}`,
      };
    values[name] = value;
  }
  return {
    kind: "ok",
    fields: {
      patch: values.patch ?? "",
      testFile: values.testFile ?? "",
      title: values.title ?? "",
      source: values.source ?? "",
    },
  };
}

function ownEntries(entry: unknown): ReadonlyMap<string, unknown> {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry))
    return new Map();
  return new Map(Object.entries(entry));
}

function readRemovesBound(
  own: ReadonlyMap<string, unknown>,
  where: string,
):
  | { readonly kind: "ok"; readonly removesBound: true | undefined }
  | { readonly kind: "refused"; readonly message: string } {
  const removesBound = own.get("removesBound");
  if (removesBound === undefined || removesBound === true)
    return { kind: "ok", removesBound };
  return {
    kind: "refused",
    message: `${where} has removesBound ${JSON.stringify(removesBound)}. Repair: ${repairFor.removesBound}`,
  };
}

function parseFaultFields(
  entry: unknown,
  where: string,
  root: string,
  exists: (path: string) => boolean,
):
  | { readonly kind: "ok"; readonly fault: Fault }
  | { readonly kind: "refused"; readonly message: string } {
  const own = ownEntries(entry);
  const rawId = own.get("id");
  if (!isFaultId(rawId))
    return {
      kind: "refused",
      message: `${where} needs a non-empty string id. Repair: ${repairFor.id}`,
    };
  const strings = readRequiredStrings(own, where);
  if (strings.kind === "refused") return strings;
  const bound = readRemovesBound(own, where);
  if (bound.kind === "refused") return bound;
  if (!exists(join(root, strings.fields.testFile)))
    return {
      kind: "refused",
      message: `${where} names testFile ${strings.fields.testFile}, which does not exist. Repair: ${repairFor.testFile}`,
    };
  const fault: Fault =
    bound.removesBound === true
      ? { id: rawId, ...strings.fields, removesBound: true }
      : { id: rawId, ...strings.fields };
  return { kind: "ok", fault };
}

export function parseFault(
  entry: unknown,
  where: string,
  root: string,
  exists: (path: string) => boolean = defaultListing.exists,
): Fault {
  const parsed = parseFaultFields(entry, where, root, exists);
  switch (parsed.kind) {
    case "ok":
      return parsed.fault;
    case "refused":
      throw new Error(parsed.message);
    default: {
      const unhandled: never = parsed;
      throw new Error(`Unhandled fault parse result: ${String(unhandled)}`);
    }
  }
}

function readOneRecord(
  root: string,
  entry: string,
  files: RecordFileListing,
):
  | { readonly kind: "ok"; readonly fault: Fault; readonly file: string }
  | {
      readonly kind: "refused";
      readonly file: string;
      readonly message: string;
    } {
  const file = `${faultRecordsFolder}/${entry}`;
  if (!entry.endsWith(".json"))
    return {
      kind: "refused",
      file,
      message: `${file} is not a .json fault record file. Repair: remove ${file} or rename it to <id>.json.`,
    };
  let parsed: unknown;
  try {
    parsed = JSON.parse(files.readText(join(root, file)));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      kind: "refused",
      file,
      message: `${file} is not valid JSON (${detail}). Repair: fix the JSON syntax in ${file}.`,
    };
  }
  const result = parseFaultFields(parsed, file, root, files.exists);
  if (result.kind === "refused")
    return { kind: "refused", file, message: result.message };
  const expected = `${result.fault.id}.json`;
  if (entry !== expected)
    return {
      kind: "refused",
      file,
      message: `${file} holds id ${result.fault.id}, which does not match its file name. Repair: rename ${file} to ${faultRecordsFolder}/${expected} or update its id field.`,
    };
  return { kind: "ok", fault: result.fault, file };
}

export function readRecords(
  root: string,
  files: RecordFileListing = defaultListing,
): ReadRecordsResult {
  if (files.exists(join(root, legacyFaultRecordsPath)))
    return {
      kind: "refused",
      file: legacyFaultRecordsPath,
      message: `${legacyFaultRecordsPath} is the old single-file records store and is no longer read. Repair: move its records into ${faultRecordsFolder}/<id>.json and delete ${legacyFaultRecordsPath}.`,
    };
  const folder = join(root, faultRecordsFolder);
  if (!files.exists(folder)) return { kind: "records", records: [] };
  const faults: Fault[] = [];
  const seenLower = new Map<
    string,
    { readonly id: FaultId; readonly file: string }
  >();
  for (const entry of files.listFolder(folder)) {
    if (entry.startsWith(".")) continue;
    const loaded = readOneRecord(root, entry, files);
    if (loaded.kind === "refused") return loaded;
    const lower = loaded.fault.id.toLowerCase();
    const prior = seenLower.get(lower);
    if (prior !== undefined)
      return {
        kind: "refused",
        file: loaded.file,
        message: `${loaded.file} (${loaded.fault.id}) clashes with ${prior.file} (${prior.id}) by letter case. Repair: rename one record id so the two differ by more than letter case.`,
      };
    seenLower.set(lower, { id: loaded.fault.id, file: loaded.file });
    faults.push(loaded.fault);
  }
  const sorted = faults.toSorted((left, right) =>
    byCodeUnit(left.id, right.id),
  );
  return { kind: "records", records: sorted };
}

export function readRecordsOrThrow(
  root: string,
  files: RecordFileListing = defaultListing,
): readonly Fault[] {
  const result = readRecords(root, files);
  switch (result.kind) {
    case "records":
      return result.records;
    case "refused":
      throw new Error(result.message);
    default: {
      const unhandled: never = result;
      throw new Error(`Unhandled record read result: ${String(unhandled)}`);
    }
  }
}

export function checkRecordPatchIntegrity(
  records: readonly Fault[],
  patchFiles: readonly string[],
): RecordPatchIntegrityResult {
  const problems: string[] = [];
  const knownPatches = new Set(
    patchFiles.map((name) => `${patchFolder}/${name}`),
  );
  const owners = new Map<string, FaultId[]>();
  for (const record of records) {
    const existing = owners.get(record.patch);
    if (existing === undefined) owners.set(record.patch, [record.id]);
    else existing.push(record.id);
    if (!knownPatches.has(record.patch))
      problems.push(
        `${recordFilePath(record.id)} names ${record.patch}, which does not exist in ${patchFolder}. Repair: add ${record.patch} or delete ${recordFilePath(record.id)}.`,
      );
  }
  for (const [patch, ids] of [...owners.entries()].toSorted(([a], [b]) =>
    byCodeUnit(a, b),
  ))
    if (ids.length > 1)
      problems.push(
        `${patch} is named by multiple fault records (${ids.join(", ")}). Repair: give each fault record its own patch file.`,
      );
  for (const name of [...patchFiles].toSorted(byCodeUnit)) {
    const patch = `${patchFolder}/${name}`;
    if (!owners.has(patch))
      problems.push(
        `${patch} has no fault record in ${faultRecordsFolder}. Repair: add its record file or delete ${patch}.`,
      );
  }
  return problems.length === 0 ? { kind: "ok" } : { kind: "refused", problems };
}
