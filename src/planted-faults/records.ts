import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const faultRecordsPath = "tests/planted-faults/fault-records.json";
export const patchFolder = "tests/planted-faults/patches";

export type Fault = {
  id: string;
  patch: string;
  testFile: string;
  title: string;
  source: string;
  removesBound?: true;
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

export function parseFault(entry: unknown, where: string, root: string): Fault {
  const own = new Map<string, unknown>(
    typeof entry === "object" && entry !== null ? Object.entries(entry) : [],
  );
  const field = (name: keyof Fault): string => {
    const value = own.get(name);
    if (typeof value !== "string" || value === "")
      throw new Error(
        `${where} needs a non-empty string ${name}. Repair: ${repairFor[name]}`,
      );
    return value;
  };
  const fault = {
    id: field("id"),
    patch: field("patch"),
    testFile: field("testFile"),
    title: field("title"),
    source: field("source"),
  };
  const removesBound = own.get("removesBound");
  if (removesBound !== undefined && removesBound !== true)
    throw new Error(
      `${where} has removesBound ${JSON.stringify(removesBound)}. Repair: ${repairFor.removesBound}`,
    );
  if (!existsSync(join(root, fault.testFile)))
    throw new Error(
      `${where} names testFile ${fault.testFile}, which does not exist. Repair: ${repairFor.testFile}`,
    );
  return removesBound === true ? { ...fault, removesBound } : fault;
}

export function readRecords(root: string): Fault[] {
  const path = join(root, faultRecordsPath);
  if (!existsSync(path)) return [];
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(parsed))
    throw new Error(
      `${faultRecordsPath} must hold an array of fault records. Repair: make its top level one JSON array.`,
    );
  const faults = parsed.map((entry, index) =>
    parseFault(entry, `${faultRecordsPath} record ${index}`, root),
  );
  const ids = new Set<string>();
  for (const { id } of faults) {
    if (ids.has(id))
      throw new Error(
        `${faultRecordsPath} lists ${id} twice. Repair: remove one record, or give it another id.`,
      );
    ids.add(id);
  }
  return faults;
}
