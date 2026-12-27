import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { patchChangesLateFailureWait } from "./late-failure-wait.ts";

export const faultRecordsFolder = "tests/planted-faults/fault-records";
const legacyFaultRecordsPath = "tests/planted-faults/fault-records.json";
export const patchFolder = "tests/planted-faults/patches";

export type FaultId = string & { readonly __brand: "FaultId" };

function isFaultId(value: unknown): value is FaultId {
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
  readonly keepLateFailureWait?: true;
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
  keepLateFailureWait:
    "write true for a fault whose patch changes the test preload's late failure wait, or whose test needs that wait on to fail; otherwise leave it out.",
};

export function recordFilePath(id: FaultId): string {
  return `${faultRecordsFolder}/${id}.json`;
}

const byCodeUnit = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

type FlagFaultField = "removesBound" | "keepLateFailureWait";
type StringFaultField = Exclude<keyof Fault, "id" | FlagFaultField>;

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

function readFlags(
  own: ReadonlyMap<string, unknown>,
  where: string,
  patch: string | undefined,
):
  | {
      readonly kind: "ok";
      readonly flags: { readonly [K in FlagFaultField]?: true };
    }
  | { readonly kind: "refused"; readonly message: string } {
  const flags: { [K in FlagFaultField]?: true } = {};
  const problems: FlagProblem[] = [];
  for (const name of ["removesBound", "keepLateFailureWait"] as const) {
    const value = own.get(name);
    if (value === true) flags[name] = true;
    else if (value !== undefined)
      problems.push({ name, said: `has ${name} ${JSON.stringify(value)}` });
  }
  const problem = problems[0] ?? waitFlagProblem(flags, patch);
  if (problem === undefined) return { kind: "ok", flags };
  return {
    kind: "refused",
    message: `${where} ${problem.said}. Repair: ${repairFor[problem.name]}`,
  };
}

type FlagProblem = { readonly name: FlagFaultField; readonly said: string };

function waitFlagProblem(
  flags: { readonly keepLateFailureWait?: true },
  patch: string | undefined,
): FlagProblem | undefined {
  if (flags.keepLateFailureWait === true || patch === undefined)
    return undefined;
  if (!patchChangesLateFailureWait(patch)) return undefined;
  return {
    name: "keepLateFailureWait",
    said: "patches the test preload's late failure wait without keepLateFailureWait",
  };
}

function parseFaultFields(
  entry: unknown,
  where: string,
  root: string,
  exists: (path: string) => boolean,
  readText: (path: string) => string,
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
  if (!exists(join(root, strings.fields.testFile)))
    return {
      kind: "refused",
      message: `${where} names testFile ${strings.fields.testFile}, which does not exist. Repair: ${repairFor.testFile}`,
    };
  const patchPath = join(root, strings.fields.patch);
  const flags = readFlags(
    own,
    where,
    exists(patchPath) ? readText(patchPath) : undefined,
  );
  if (flags.kind === "refused") return flags;
  return {
    kind: "ok",
    fault: { id: rawId, ...strings.fields, ...flags.flags },
  };
}

export function parseFault(
  entry: unknown,
  where: string,
  root: string,
  exists: (path: string) => boolean = defaultListing.exists,
  readText: (path: string) => string = defaultListing.readText,
): Fault {
  const parsed = parseFaultFields(entry, where, root, exists, readText);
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
  const result = parseFaultFields(
    parsed,
    file,
    root,
    files.exists,
    files.readText,
  );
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
