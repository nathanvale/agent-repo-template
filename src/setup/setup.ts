import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ProgramsCapability, StateCapability } from "agent-cli-kernel";
import type { TransactionResult } from "agent-cli-kernel/addons/state";
import {
  readToolchain,
  TOOLCHAIN_DIAGNOSTICS,
} from "../../scripts/check-toolchain.ts";
import {
  compareVersions,
  createMiseAdapter,
  type MiseAdapter,
  type MiseInstallResult,
} from "../../scripts/mise-adapter.ts";
import { doctor } from "../doctor/doctor.ts";
import type { PathBoundary } from "../shared/programs.ts";
import { resolveCheckoutRoot } from "../shared/programs.ts";
import {
  type FrontDoorState,
  resolvedPathOf,
  stateHomeVariable,
} from "../shared/state-home.ts";
import { boundedMessage, failureWords, runTurboTasks } from "../turbo/turbo.ts";

export const setupIdentity = "bun-typescript-template.setup";
export const tasksRepair =
  "read each failed task's log file above, fix the failure (run bun install --frozen-lockfile first in a fresh worktree), then run bun run setup again.";
export const doctorRepair =
  "apply the repair the message names, then run bun run setup again.";
export const installFailedRepair =
  "run mise install --locked directly to read its error, fix the lock or network issue, then run bun run setup again.";
export const installTimedOutRepair =
  "check network access and rerun bun run setup (or run mise install --locked directly).";
const pendingRepair =
  "run bun run pending to see the unfinished change and its operation id";
export const heldRepair = `Repair: ${pendingRepair}, wait for the other setup run to finish, then run bun run setup again.`;
export const unresolvedRepair = `Repair: ${pendingRepair}, and check that unfinished change by hand. Setup for this checkout stays blocked until that case is closed.`;
export const unavailableRepair = `Repair: check that ${stateHomeVariable} points to a writable folder, then run bun run setup again.`;
export const unconfirmedRepair = `Repair: ${pendingRepair}, run mise which bun and bun --version to confirm the installed Bun, then run bun run setup again.`;

export type Environment = Readonly<Record<string, string | undefined>>;

export type SetupCommandOptions = {
  readonly mise?: MiseAdapter | undefined;
  readonly installTimeoutMilliseconds?: number | undefined;
  readonly activeBunVersion?: string | undefined;
  readonly activeBunPath?: string | undefined;
};

export type SetupInstallOutcome =
  | "installed"
  | "already-present"
  | "mise-missing"
  | "failed"
  | "timed-out";

function confirmPinnedBun(
  mise: MiseAdapter,
  root: string,
  env: Environment,
  pin: string,
): boolean {
  const which = mise.whichBun({ cwd: root, env });
  if (which.kind !== "ok" || which.path === "") return false;
  const reported = mise.bunVersionAt(which.path, { cwd: root, env });
  return reported.kind === "ok" && reported.version === pin;
}

type InstallPlan =
  | {
      readonly kind: "skip";
      readonly status: "already-present" | "mise-missing";
    }
  | { readonly kind: "install"; readonly pin: string };

function planInstall(
  mise: MiseAdapter,
  root: string,
  env: Environment,
): InstallPlan {
  const miseTomlPath = join(root, "mise.toml");
  const localPath = join(root, ".config/mise.toml");
  const config = readToolchain({
    miseToml: existsSync(miseTomlPath)
      ? readFileSync(miseTomlPath, "utf8")
      : null,
    localMiseToml: existsSync(localPath)
      ? readFileSync(localPath, "utf8")
      : null,
  });
  if (!config.ok || !existsSync(join(root, "mise.lock")))
    return { kind: "skip", status: "already-present" };
  const version = mise.version({ cwd: root, env });
  if (version.kind === "missing")
    return { kind: "skip", status: "mise-missing" };
  if (
    version.kind !== "ok" ||
    compareVersions(version.version, config.minVersion) < 0
  )
    return { kind: "skip", status: "already-present" };
  if (confirmPinnedBun(mise, root, env, config.pin))
    return { kind: "skip", status: "already-present" };
  return { kind: "install", pin: config.pin };
}

function refusalCause(kind: string) {
  if (kind === "held-lock") return "DOMAIN_SETUP_HELD" as const;
  if (kind === "unresolved-case") return "DOMAIN_SETUP_UNRESOLVED" as const;
  return "DOMAIN_SETUP_UNAVAILABLE" as const;
}

function refusalRepair(kind: string): string {
  if (kind === "held-lock") return heldRepair;
  if (kind === "unresolved-case") return unresolvedRepair;
  return unavailableRepair;
}

type InstallStepFailure = {
  readonly causeCode:
    | "DOMAIN_SETUP_INSTALL_TIMED_OUT"
    | "DOMAIN_SETUP_INSTALL_FAILED"
    | "DOMAIN_SETUP_UNCONFIRMED";
  readonly message: string;
};

function classifyInstallFailure(
  plan: InstallPlan,
  installResult: MiseInstallResult,
  transactionState: string,
): InstallStepFailure | undefined {
  if (plan.kind !== "install") return undefined;
  if (installResult.kind === "timed-out")
    return {
      causeCode: "DOMAIN_SETUP_INSTALL_TIMED_OUT",
      message: `Setup stopped at the install step: ${installResult.command} timed out after ${String(installResult.limitMilliseconds)} ms. Repair: ${installTimedOutRepair}`,
    };
  if (installResult.kind === "exited")
    return {
      causeCode: "DOMAIN_SETUP_INSTALL_FAILED",
      message: `Setup stopped at the install step: mise install --locked exited ${String(installResult.exitCode)} (${installResult.stderrFirstLine}). Repair: ${installFailedRepair}`,
    };
  if (installResult.kind !== "missing" && transactionState !== "completed")
    return {
      causeCode: "DOMAIN_SETUP_UNCONFIRMED",
      message: `Setup ran mise install --locked, but mise which bun did not confirm bun@${plan.pin}. ${unconfirmedRepair}`,
    };
  return undefined;
}

function formatTasksFailure(
  ran: Exclude<Awaited<ReturnType<typeof runTurboTasks>>, { kind: "passed" }>,
): string {
  const summary =
    ran.kind === "missing"
      ? `turbo cannot run (${ran.detail})`
      : `failed: ${failureWords(ran.failed, ran.note)}`;
  return boundedMessage(
    `Setup stopped at the tasks step: ${summary}`,
    ran.kind === "missing" ? "" : ran.output,
    tasksRepair,
  );
}

function resolveInstallOutcome(
  plan: InstallPlan,
  installResult: MiseInstallResult,
): SetupInstallOutcome {
  if (plan.kind === "skip") return plan.status;
  return installResult.kind === "missing" ? "mise-missing" : "installed";
}

function collectWarnings(
  results: readonly {
    readonly status: "ok" | "FAIL" | "WARN";
    readonly check: string;
    readonly detail: string;
  }[],
  installOutcome: SetupInstallOutcome,
): readonly string[] {
  const warnings = results
    .filter((result) => result.status === "WARN")
    .map((result) => ` Warning [${result.check}]: ${result.detail}`);
  if (
    installOutcome === "mise-missing" &&
    !results.some((result) => result.check === "mise")
  )
    warnings.unshift(
      ` Warning [mise]: D1: mise is not installed on PATH. Repair: ${TOOLCHAIN_DIAGNOSTICS.D1.repair}`,
    );
  return warnings;
}

async function runInstallTransaction(
  state: FrontDoorState,
  stateCap: StateCapability<"mise.install-locked">,
  mise: MiseAdapter,
  root: string,
  environment: Environment,
  plan: InstallPlan,
  timeoutMilliseconds: number | undefined,
) {
  const installState: { result: MiseInstallResult } = {
    result: { kind: "ok" },
  };
  const outcome = await state.transaction(
    stateCap,
    {
      command: setupIdentity,
      scope: { resources: [{ resource: "checkout", key: root }] },
      facts: { root, mode: plan.kind },
      supersedeUnresolved: true,
    },
    async (transaction) => {
      await transaction.record(
        "mise.install-locked",
        async () => {
          if (plan.kind !== "install") return;
          installState.result = await mise.installLocked({
            cwd: root,
            env: environment,
            timeoutMilliseconds,
          });
        },
        () => {
          if (plan.kind !== "install" || installState.result.kind === "missing")
            return Promise.resolve(true);
          if (installState.result.kind !== "ok") return Promise.resolve(false);
          return Promise.resolve(
            confirmPinnedBun(mise, root, environment, plan.pin),
          );
        },
      );
    },
  );
  return { outcome, installResult: installState.result };
}

export type SetupOutcome =
  | {
      readonly kind: "unchanged";
      readonly causeCode:
        | "DOMAIN_SETUP_HELD"
        | "DOMAIN_SETUP_UNRESOLVED"
        | "DOMAIN_SETUP_UNAVAILABLE";
      readonly message: string;
    }
  | {
      readonly kind: "failed";
      readonly causeCode:
        | "DOMAIN_SETUP_INSTALL_TIMED_OUT"
        | "DOMAIN_SETUP_INSTALL_FAILED"
        | "DOMAIN_SETUP_UNCONFIRMED"
        | "DOMAIN_SETUP_DOCTOR_STEP_FAILED"
        | "DOMAIN_SETUP_TASKS_STEP_FAILED";
      readonly message: string;
      readonly transaction: Extract<
        TransactionResult<"mise.install-locked">,
        { readonly kind: "ran" }
      >["proof"];
    }
  | {
      readonly kind: "completed";
      readonly message: string;
      readonly data: {
        readonly root: string;
        readonly install: SetupInstallOutcome;
        readonly tasks: "ran" | "skipped";
        readonly warnings: number;
      };
      readonly transaction: Extract<
        TransactionResult<"mise.install-locked">,
        { readonly kind: "ran" }
      >["proof"];
    };

export async function executeSetup(request: {
  readonly state: FrontDoorState;
  readonly stateCap: StateCapability<"mise.install-locked">;
  readonly programs: ProgramsCapability;
  readonly parsePath: PathBoundary;
  readonly environment: Environment;
  readonly input: {
    readonly "--root"?: string | undefined;
    readonly "--home"?: string | undefined;
    readonly "--no-tasks"?: boolean | undefined;
  };
  readonly options: SetupCommandOptions;
}): Promise<SetupOutcome> {
  const { state, stateCap, programs, parsePath, environment, input, options } =
    request;
  const mise = options.mise ?? createMiseAdapter();
  const root = resolvedPathOf(resolveCheckoutRoot(input["--root"]));
  const plan = planInstall(mise, root, environment);
  const { outcome, installResult } = await runInstallTransaction(
    state,
    stateCap,
    mise,
    root,
    environment,
    plan,
    options.installTimeoutMilliseconds,
  );
  if (outcome.kind !== "ran")
    return {
      kind: "unchanged",
      causeCode: refusalCause(outcome.kind),
      message: `Setup did not run for ${root}: ${outcome.kind}. ${refusalRepair(outcome.kind)}`,
    };
  const { proof } = outcome;
  if (proof.transactionState === "unchanged")
    return {
      kind: "unchanged",
      causeCode: "DOMAIN_SETUP_UNAVAILABLE",
      message: `Setup did not record the mise install for ${root}. ${unavailableRepair}`,
    };
  const installFailure = classifyInstallFailure(
    plan,
    installResult,
    proof.transactionState,
  );
  if (installFailure !== undefined)
    return {
      kind: "failed",
      causeCode: installFailure.causeCode,
      message: installFailure.message,
      transaction: proof,
    };

  const installOutcome = resolveInstallOutcome(plan, installResult);
  const report = await doctor(
    root,
    undefined,
    { home: input["--home"], environment },
    {
      mise,
      activeBunVersion: options.activeBunVersion,
      activeBunPath: options.activeBunPath,
    },
  );
  const failed = report.results.find((result) => result.status === "FAIL");
  if (failed !== undefined)
    return {
      kind: "failed",
      causeCode: "DOMAIN_SETUP_DOCTOR_STEP_FAILED",
      message: `Setup stopped at the doctor step: ${failed.check}: ${failed.detail}`,
      transaction: proof,
    };

  const skipTasks = input["--no-tasks"] === true;
  if (!skipTasks) {
    const ran = await runTurboTasks(programs, parsePath, root, [
      "build",
      "test",
    ]);
    if (ran.kind !== "passed")
      return {
        kind: "failed",
        causeCode: "DOMAIN_SETUP_TASKS_STEP_FAILED",
        message: formatTasksFailure(ran),
        transaction: proof,
      };
  }

  const warnings = collectWarnings(report.results, installOutcome);
  return {
    kind: "completed",
    message: `Ready.${warnings.join("")}`,
    data: {
      root,
      install: installOutcome,
      tasks: skipTasks ? "skipped" : "ran",
      warnings: warnings.length,
    },
    transaction: proof,
  };
}
