import { decodeStrict } from "../../scripts/strict-text.ts";
import { KernelRefusal } from "../kernel/kernel.ts";

const SCHEMA_VERSION = 1;
const MAX_CAUSE_DEPTH = 8;

export const RUNTIME_FAILURE_REPAIR =
  "correct what the message names, then rerun the same command";

export class CliError extends Error {
  readonly code: string;
  readonly repair: string;
  readonly exitCode: number;
  readonly retrySafe: boolean;
  constructor(
    code: string,
    message: string,
    repair: string,
    exitCode: number,
    retrySafe: boolean,
    options?: { readonly cause?: unknown },
  ) {
    super(
      message,
      options !== undefined && Object.hasOwn(options, "cause")
        ? { cause: options.cause }
        : undefined,
    );
    this.code = code;
    this.repair = repair;
    this.exitCode = exitCode;
    this.retrySafe = retrySafe;
  }
}

function formatPrimitiveCause(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (value === null) return "null";
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint" ||
    typeof value === "symbol"
  ) {
    return String(value);
  }
  return undefined;
}

function formatObjectCause(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "[unserializable object]";
  } catch (error) {
    return error instanceof TypeError
      ? "[unserializable object]"
      : "[unserializable value]";
  }
}

function formatCauseValue(value: unknown): string {
  if (value instanceof Error) return value.message.trim();
  const primitive = formatPrimitiveCause(value);
  if (primitive !== undefined) return primitive;
  if (typeof value === "function") {
    return `[Function: ${value.name || "anonymous"}]`;
  }
  return formatObjectCause(value);
}

function nextCauseOf(value: unknown): unknown {
  return value instanceof Error && Object.hasOwn(value, "cause")
    ? value.cause
    : undefined;
}

function isRedundantWrapper(
  first: boolean,
  current: unknown,
  formatted: string,
  outerMessage: string,
): boolean {
  if (!first || !(current instanceof Error)) return false;
  if (current instanceof KernelRefusal && current.reason === outerMessage) {
    return true;
  }
  return formatted === "" || formatted === outerMessage.trim();
}

function causesOf(failure: CliError): readonly string[] {
  if (!Object.hasOwn(failure, "cause")) return [];
  const causes: string[] = [];
  const seen = new Set<unknown>([failure]);
  let current: unknown = failure.cause;
  let first = true;
  while (current !== undefined && !seen.has(current)) {
    seen.add(current);
    const formatted = formatCauseValue(current);
    const skip = isRedundantWrapper(first, current, formatted, failure.message);
    first = false;
    if (!skip && formatted !== "") {
      if (causes.length >= MAX_CAUSE_DEPTH) {
        causes.push("further causes omitted");
        break;
      }
      causes.push(formatted);
    }
    current = nextCauseOf(current);
  }
  return causes;
}

function failureOf(error: unknown): CliError {
  if (error instanceof CliError) return error;
  if (error instanceof KernelRefusal)
    return new CliError(error.code, error.reason, error.repair, 1, false, {
      cause: error,
    });
  const message = error instanceof Error ? error.message : "";
  return new CliError(
    "runtime_failure",
    message.trim() === "" ? "it failed and gave no message" : message,
    RUNTIME_FAILURE_REPAIR,
    1,
    false,
    { cause: error },
  );
}

export function writeCliError(error: unknown, json: boolean): number {
  const failure = failureOf(error);
  const causes = causesOf(failure);
  const envelope = {
    schemaVersion: SCHEMA_VERSION,
    status: "refused",
    error: {
      code: failure.code,
      message: failure.message,
      repair: failure.repair,
      retrySafe: failure.retrySafe,
      ...(causes.length > 0 ? { causes } : {}),
    },
  };
  const causeLines = causes.map((cause) => `Cause: ${cause}\n`).join("");
  process.stderr.write(
    json
      ? `${JSON.stringify(envelope)}\n`
      : `${failure.message}\n${causeLines}Repair: ${failure.repair}\n`,
  );
  return failure.exitCode;
}

export function decodeUtf8Strict(bytes: Uint8Array, label: string): string {
  const decoded = decodeStrict(bytes);
  if (decoded.kind === "not-utf8") {
    throw new CliError(
      "invalid_utf8",
      `${label} is not valid UTF-8 text`,
      `fix or replace ${label} with valid UTF-8 text, then rerun`,
      1,
      false,
      { cause: decoded.cause },
    );
  }
  return decoded.text;
}
