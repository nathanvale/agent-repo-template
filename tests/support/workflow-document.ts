import { readFileSync } from "node:fs";

export type PlainObject = Record<string, unknown>;

export function asRecord(value: unknown): PlainObject | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.fromEntries(Object.entries(value));
}

export function own(record: PlainObject, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

export function scalar(value: unknown): string | undefined {
  return typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
    ? String(value)
    : undefined;
}

export function parseActionPin(
  uses: string,
): [action: string, ref: string] | undefined {
  const match = /^([^@/\s]+\/[^@\s]+)@([^\s]+)$/.exec(uses);
  const action = match?.[1];
  const ref = match?.[2];
  return action !== undefined && ref !== undefined ? [action, ref] : undefined;
}

export function parseYamlFile(
  path: string,
  label: string,
): {
  readonly document?: PlainObject;
  readonly raw?: string;
  readonly error?: string;
} {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    return {
      error: `${label} cannot be read: ${error instanceof Error ? error.message : String(error)}. Repair: restore ${label} as a readable UTF-8 YAML file.`,
    };
  }
  try {
    const parsed = asRecord(Bun.YAML.parse(raw));
    if (parsed === undefined)
      return {
        error: `${label} is not a YAML mapping. Repair: write a valid GitHub Actions workflow mapping in ${label}.`,
      };
    return { document: parsed, raw };
  } catch (error) {
    return {
      error: `${label} is not valid YAML: ${error instanceof Error ? error.message : String(error)}. Repair: fix the YAML syntax in ${label}.`,
    };
  }
}

export function workflowSteps(document: PlainObject): PlainObject[] {
  const jobs = asRecord(own(document, "jobs"));
  if (jobs === undefined) return [];
  const steps: PlainObject[] = [];
  for (const job of Object.values(jobs)) {
    const body = asRecord(job);
    const list = body === undefined ? undefined : own(body, "steps");
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const record = asRecord(item);
      if (record !== undefined) steps.push(record);
    }
  }
  return steps;
}
