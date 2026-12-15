import { KernelRefusal } from "../kernel/kernel.ts";

const SCHEMA_VERSION = 1;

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
  ) {
    super(message);
    this.code = code;
    this.repair = repair;
    this.exitCode = exitCode;
    this.retrySafe = retrySafe;
  }
}

function failureOf(error: unknown): CliError {
  if (error instanceof CliError) return error;
  if (error instanceof KernelRefusal)
    return new CliError(error.code, error.reason, error.repair, 1, false);
  const message = error instanceof Error ? error.message : "";
  return new CliError(
    "runtime_failure",
    message.trim() === "" ? "it failed and gave no message" : message,
    RUNTIME_FAILURE_REPAIR,
    1,
    false,
  );
}

export function writeCliError(error: unknown, json: boolean): number {
  const failure = failureOf(error);
  const envelope = {
    schemaVersion: SCHEMA_VERSION,
    status: "refused",
    error: {
      code: failure.code,
      message: failure.message,
      repair: failure.repair,
      retrySafe: failure.retrySafe,
    },
  };
  process.stderr.write(
    json
      ? `${JSON.stringify(envelope)}\n`
      : `${failure.message}\nRepair: ${failure.repair}\n`,
  );
  return failure.exitCode;
}

const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function decodeUtf8Strict(bytes: Uint8Array, label: string): string {
  try {
    return STRICT_UTF8.decode(bytes);
  } catch {
    throw new CliError(
      "invalid_utf8",
      `${label} is not valid UTF-8 text`,
      `fix or replace ${label} with valid UTF-8 text, then rerun`,
      1,
      false,
    );
  }
}
