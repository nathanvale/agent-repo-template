import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readToolchain } from "../../../scripts/check-toolchain.ts";
import {
  createMiseAdapter,
  LOCK_COMMAND,
  type MiseAdapter,
  type MiseLockResult,
} from "../../../scripts/mise-adapter.ts";
import { CliError } from "../../shared/cli-error.ts";
import { type ProcessEnvMap, readCommittedBytesAt } from "../git.ts";
import {
  createTemplateUpgradeApplyStep,
  skipTemplateUpgradeSteps,
  type TemplateUpgradeApplyStep,
  type TemplateUpgradePlanRefusal,
} from "../report.ts";
import {
  noCheckTemplateUpgradeSteps,
  recordedHitsRequestFor,
} from "../recorded-hits/recorded-hits.ts";
import type { TemplateUpgradeInputs } from "../inputs.ts";
import type { PackageDependencyChange } from "./json-merge.ts";
import { skipJsonFormatSteps } from "./json-format.ts";
import { isTemplateUpgradeConflict, type TemplateUpgradeRow } from "./merge.ts";

const MISE_TOML_FILE = "mise.toml";
const MISE_LOCK_FILE = "mise.lock";
export const MISE_LOCK_STEP = LOCK_COMMAND;

const UTF8_DECODER = new TextDecoder("utf-8");

function readOptionalUtf8(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function miseTomlConflicted(rows: readonly TemplateUpgradeRow[]): boolean {
  return rows.some(
    (row) =>
      row.path === MISE_TOML_FILE && isTemplateUpgradeConflict(row.outcome),
  );
}

function miseLockNeeded(rows: readonly TemplateUpgradeRow[]): boolean {
  return rows.some(
    (row) =>
      (row.path === MISE_LOCK_FILE && row.outcome === "regenerate") ||
      (row.path === MISE_TOML_FILE &&
        row.outcome !== "untouched" &&
        row.outcome !== "already-applied" &&
        row.outcome !== "delete"),
  );
}

export function assertMiseAvailableForPlan(options: {
  readonly rows: readonly TemplateUpgradeRow[];
  readonly worktree: string;
  readonly env: ProcessEnvMap;
  readonly mise?: MiseAdapter | undefined;
}): void {
  if (!miseLockNeeded(options.rows)) return;
  const mise = options.mise ?? createMiseAdapter();
  const version = mise.version({ cwd: options.worktree, env: options.env });
  if (version.kind === "missing")
    throw new CliError(
      "mise_missing",
      `D1u: mise is not installed on PATH, so Template upgrade cannot run ${MISE_LOCK_STEP}`,
      "install mise (for example brew install mise), run mise install --locked, then rerun template-upgrade",
      1,
      false,
    );
}

export function miseBunConflictRefusals(options: {
  readonly repository: string;
  readonly repositoryHead: string;
  readonly newFolder: string;
  readonly rows: readonly TemplateUpgradeRow[];
  readonly env: ProcessEnvMap;
}): readonly TemplateUpgradePlanRefusal[] {
  if (!miseTomlConflicted(options.rows)) return [];
  const oursBytes = readCommittedBytesAt(
    options.repository,
    options.repositoryHead,
    MISE_TOML_FILE,
    options.env,
  );
  const oursToml =
    oursBytes === undefined ? null : UTF8_DECODER.decode(oursBytes);
  const newToml = readOptionalUtf8(join(options.newFolder, MISE_TOML_FILE));
  const oursConfig = readToolchain({ miseToml: oursToml });
  const newConfig = readToolchain({ miseToml: newToml });
  if (!oursConfig.ok || !newConfig.ok) return [];
  return [
    {
      message: `D16: ${MISE_TOML_FILE} conflicts on bun (repository has ${oursConfig.pin}, template has ${newConfig.pin}).`,
      repair: `resolve the bun line in ${MISE_TOML_FILE}, run ${MISE_LOCK_STEP}, then rerun template-upgrade.`,
    },
  ];
}

function withSkippedMiseLockSteps(
  rows: readonly TemplateUpgradeRow[],
  reason: string,
  steps: readonly TemplateUpgradeApplyStep[],
): readonly TemplateUpgradeApplyStep[] {
  if (!miseLockNeeded(rows)) return steps;
  const stepReason =
    reason === "conflicts" && miseTomlConflicted(rows)
      ? "mise.toml conflicted"
      : reason;
  return Object.freeze([
    createTemplateUpgradeApplyStep(
      MISE_LOCK_STEP,
      false,
      "skipped",
      stepReason,
    ),
    ...steps,
  ]);
}

export function skippedConflictSteps(
  rows: readonly TemplateUpgradeRow[],
): readonly TemplateUpgradeApplyStep[] {
  return withSkippedMiseLockSteps(
    rows,
    "conflicts",
    skipTemplateUpgradeSteps("conflicts"),
  );
}

function formatMiseLockFailure(
  result: Exclude<MiseLockResult, { kind: "ok" }>,
): string {
  switch (result.kind) {
    case "missing":
      return `D19: ${MISE_LOCK_STEP} could not start because mise is not installed on PATH. Repair: install mise, then run ${MISE_LOCK_STEP}.`;
    case "timed-out":
      return `D19: ${result.command} timed out after ${String(result.limitMilliseconds)} ms. Repair: check network access and run ${MISE_LOCK_STEP}.`;
    case "exited":
      return `D19: ${MISE_LOCK_STEP} exited ${String(result.exitCode)} (${result.stderrFirstLine}). Repair: run ${MISE_LOCK_STEP} in the upgrade worktree to inspect the error.`;
    default: {
      const unhandled: never = result;
      return unhandled;
    }
  }
}

export function installFailedSteps(
  miseSteps: readonly TemplateUpgradeApplyStep[],
  keyMergedPaths: readonly string[],
): readonly TemplateUpgradeApplyStep[] {
  return [
    ...miseSteps,
    createTemplateUpgradeApplyStep("bun install", true, "failed"),
    ...skipJsonFormatSteps(keyMergedPaths, "bun install failed"),
    createTemplateUpgradeApplyStep(
      "bun run check",
      false,
      "skipped",
      "bun install failed",
    ),
  ];
}

export function formatFailedSteps(
  miseSteps: readonly TemplateUpgradeApplyStep[],
  formatStep: TemplateUpgradeApplyStep["command"],
): readonly TemplateUpgradeApplyStep[] {
  return [
    ...miseSteps,
    createTemplateUpgradeApplyStep("bun install", true, "passed"),
    createTemplateUpgradeApplyStep(formatStep, true, "failed"),
    createTemplateUpgradeApplyStep(
      "bun run check",
      false,
      "skipped",
      `${formatStep} failed`,
    ),
  ];
}

export async function runMiseLockStep(options: {
  readonly worktree: string;
  readonly rows: readonly TemplateUpgradeRow[];
  readonly keyMergedPaths: readonly string[];
  readonly env: ProcessEnvMap;
  readonly mise?: MiseAdapter | undefined;
}): Promise<
  | { readonly ok: true; readonly steps: readonly TemplateUpgradeApplyStep[] }
  | {
      readonly ok: false;
      readonly steps: readonly TemplateUpgradeApplyStep[];
      readonly stepResult: {
        readonly ok: false;
        readonly output: string;
        readonly exitCode: number;
        readonly timedOut: boolean;
        readonly signalCode: null;
      };
    }
> {
  if (!miseLockNeeded(options.rows)) return { ok: true, steps: [] };
  if (miseTomlConflicted(options.rows))
    return {
      ok: true,
      steps: [
        createTemplateUpgradeApplyStep(
          MISE_LOCK_STEP,
          false,
          "skipped",
          "mise.toml conflicted",
        ),
      ],
    };
  const mise = options.mise ?? createMiseAdapter();
  const result = await mise.lockBun({
    cwd: options.worktree,
    env: options.env,
  });
  if (result.kind === "ok")
    return {
      ok: true,
      steps: [createTemplateUpgradeApplyStep(MISE_LOCK_STEP, true, "passed")],
    };
  const failedReason = `${MISE_LOCK_STEP} failed`;
  return {
    ok: false,
    steps: [
      createTemplateUpgradeApplyStep(MISE_LOCK_STEP, true, "failed"),
      createTemplateUpgradeApplyStep(
        "bun install",
        false,
        "skipped",
        failedReason,
      ),
      ...skipJsonFormatSteps(options.keyMergedPaths, failedReason),
      createTemplateUpgradeApplyStep(
        "bun run check",
        false,
        "skipped",
        failedReason,
      ),
    ],
    stepResult: {
      ok: false,
      output: formatMiseLockFailure(result),
      exitCode: result.kind === "exited" ? result.exitCode : 1,
      timedOut: result.kind === "timed-out",
      signalCode: null,
    },
  };
}

export function skippedStepsAfterMiseLock(
  options: {
    readonly worktree: string;
    readonly inputs: TemplateUpgradeInputs;
    readonly env: ProcessEnvMap;
    readonly rows: readonly TemplateUpgradeRow[];
    readonly dependencyChanges: readonly PackageDependencyChange[];
    readonly keyMergedPaths: readonly string[];
  },
  miseSteps: readonly TemplateUpgradeApplyStep[],
): readonly TemplateUpgradeApplyStep[] {
  return Object.freeze([
    ...miseSteps,
    ...noCheckTemplateUpgradeSteps(
      recordedHitsRequestFor(options.worktree, options.inputs, options.env, {
        rows: options.rows,
        dependencyChanges: options.dependencyChanges,
      }),
      skipJsonFormatSteps(options.keyMergedPaths, "--no-check"),
    ),
  ]);
}
