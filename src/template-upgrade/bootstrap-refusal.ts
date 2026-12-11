import { CliError } from "../shared/cli-error.ts";
import { FRONT_DOOR_PACKAGE_OPTION, type Layout } from "../shared/layout.ts";
import { TEMPLATE_JSON_FILE } from "../shared/recipe.ts";

export interface BootstrapRun {
  readonly label: "old" | "new";
  readonly commit: string;
  readonly repositoryPinnedCommit: string;
  readonly layout: Layout;
}

interface BootstrapRefusal {
  readonly code: unknown;
  readonly message: string;
  readonly repair: unknown;
}

const UNKNOWN_ARGUMENT = "unknown_argument";

function readRecordField(record: unknown, key: string): unknown {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    return undefined;
  }
  return new Map<string, unknown>(Object.entries(record)).get(key);
}

function readBootstrapRefusal(text: string): BootstrapRefusal | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const errorField = readRecordField(parsed, "error");
  const message = readRecordField(errorField, "message");
  if (typeof message !== "string" || message === "") {
    return undefined;
  }
  return {
    code: readRecordField(errorField, "code"),
    message,
    repair: readRecordField(errorField, "repair"),
  };
}

function refusalDetail(refusal: BootstrapRefusal): string {
  return typeof refusal.repair === "string" && refusal.repair !== ""
    ? `${refusal.message} (${refusal.repair})`
    : refusal.message;
}

function failureDetail(
  refusal: BootstrapRefusal | undefined,
  stderr: string,
  stdout: string,
): string {
  if (stderr !== "") {
    return refusal === undefined ? stderr : refusalDetail(refusal);
  }
  return stdout === "" ? "bootstrap exited with no output" : stdout;
}

function lacksLayoutOption(
  run: BootstrapRun,
  refusal: BootstrapRefusal | undefined,
): boolean {
  return (
    run.layout.kind === "workspace" &&
    refusal?.code === UNKNOWN_ARGUMENT &&
    refusal.message.includes(FRONT_DOOR_PACKAGE_OPTION)
  );
}

export function bootstrapFailure(
  run: BootstrapRun,
  output: { readonly stderr: string; readonly stdout: string },
): CliError {
  const stderr = output.stderr.trim();
  const refusal = readBootstrapRefusal(stderr);
  const commit = run.commit.slice(0, 7);
  if (lacksLayoutOption(run, refusal)) {
    return new CliError(
      "regeneration_failed",
      `${run.label} bootstrap at ${commit} does not accept ${FRONT_DOOR_PACKAGE_OPTION}, so it cannot regenerate this Workspace repository`,
      `record in ${TEMPLATE_JSON_FILE} the templateRevision of a template commit whose Bootstrap accepts ${FRONT_DOOR_PACKAGE_OPTION}, such as the commit a fresh Workspace Bootstrap was made from, then rerun`,
      1,
      false,
    );
  }
  const pin = run.repositoryPinnedCommit.slice(0, 7);
  return new CliError(
    "regeneration_failed",
    `${run.label} bootstrap at ${commit} with Pin ${pin} failed: ${failureDetail(refusal, stderr, output.stdout.trim())}`,
    `ensure KERNEL_REPOSITORY holds Pin ${pin}, or move the repository's Pin if template commit ${commit} requires a newer kernel commit, then rerun`,
    1,
    false,
  );
}
