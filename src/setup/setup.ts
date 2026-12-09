import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { commonCauses, StateCapability } from "agent-cli-kernel";
import { changing, station } from "agent-cli-kernel";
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
import { cliCauses } from "../shared/causes.ts";
import {
  homeOption,
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import { doctor } from "../doctor/doctor.ts";
import type { PathBoundary } from "../shared/programs.ts";
import { checkoutRoot } from "../shared/programs.ts";
import {
  type FrontDoorState,
  missingStateHomeMessage,
  missingStateHomeRow,
  pendingStep,
  resolvedPathOf,
  stateHomeVariable,
} from "../shared/state-home.ts";
import { boundedMessage, failureWords } from "../turbo/rules.ts";
import { runTurboTasks } from "../turbo/turbo.ts";

const completedSuccess =
  "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.setup";
const tasksRepair =
  "read each failed task's log file above, fix the failure (run bun install --frozen-lockfile first in a fresh worktree), then run bun run setup again.";
const doctorRepair =
  "apply the repair the message names, then run bun run setup again.";
const installFailedRepair =
  "run mise install --locked directly to read its error, fix the lock or network issue, then run bun run setup again.";
const installTimedOutRepair =
  "check network access and rerun bun run setup (or run mise install --locked directly).";
const pendingRepair =
  "run bun run pending to see the unfinished change and its operation id";
const heldRepair = `Repair: ${pendingRepair}, wait for the other setup run to finish, then run bun run setup again.`;
const unresolvedRepair = `Repair: ${pendingRepair}, and check that unfinished change by hand. Setup for this checkout stays blocked until that case is closed.`;
const unavailableRepair = `Repair: check that ${stateHomeVariable} points to a writable folder, then run bun run setup again.`;
const unconfirmedRepair = `Repair: ${pendingRepair}, run mise which bun and bun --version to confirm the installed Bun, then run bun run setup again.`;

export type Environment = Readonly<Record<string, string | undefined>>;

type SetupInstallOutcome =
  | "installed"
  | "already-present"
  | "mise-missing"
  | "failed"
  | "timed-out";

function handoff(reason: string) {
  return {
    handoff: { owner: "human", reason, inspect: [pendingStep] },
  } as const;
}

const setupStations = [
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: completedSuccess,
    trigger:
      "The pinned Bun is installed (or already present, or mise is missing with a warning), the doctor passed, and turbo run build test exited 0.",
    guidance: { next: { kind: "done" } },
    repairAction: null,
    independentObservable: "Doctor and tasks passed.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_SETUP_DOCTOR_STEP_FAILED",
    trigger: "The doctor step reported a failed check.",
    guidance: handoff("The doctor reported a failed check."),
    repairAction: `Repair: ${doctorRepair}`,
    independentObservable: "bun run doctor reports a failed check.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_SETUP_TASKS_STEP_FAILED",
    trigger: "turbo run build test failed or could not start.",
    guidance: handoff("turbo run build test failed."),
    repairAction: `Repair: ${tasksRepair}`,
    independentObservable: "turbo run build test exited non-zero.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_SETUP_INSTALL_FAILED",
    trigger: "mise install --locked exited non-zero.",
    guidance: handoff("mise install --locked failed."),
    repairAction: `Repair: ${installFailedRepair}`,
    independentObservable: "mise install --locked exited non-zero.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_SETUP_INSTALL_TIMED_OUT",
    trigger: "mise install --locked exceeded its timeout limit.",
    guidance: handoff("mise install --locked timed out."),
    repairAction: `Repair: ${installTimedOutRepair}`,
    independentObservable: "mise install --locked timed out and was stopped.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_SETUP_UNCONFIRMED",
    trigger:
      "mise install --locked exited 0, but mise which bun did not confirm the pinned Bun version.",
    guidance: handoff(
      "Installed Bun version could not be confirmed via mise which bun.",
    ),
    repairAction: unconfirmedRepair,
    independentObservable: "mise which bun version did not match mise.toml.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_SETUP_HELD",
    trigger: "Another setup run for this checkout holds the state lock.",
    guidance: handoff("Another setup run for this checkout is in progress."),
    repairAction: heldRepair,
    independentObservable: "The state add-on refused with held-lock.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_SETUP_UNRESOLVED",
    trigger:
      "Another command left an unfinished change to this checkout, which setup cannot supersede.",
    guidance: handoff(
      "Another command left an unfinished change to this checkout.",
    ),
    repairAction: unresolvedRepair,
    independentObservable: "The state add-on refused with unresolved-case.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode: "DOMAIN_SETUP_UNAVAILABLE",
    trigger: "The state folder cannot record a setup transaction.",
    guidance: handoff("The state folder is unavailable."),
    repairAction: unavailableRepair,
    independentObservable: "The state add-on refused the transaction.",
  }),
  missingStateHomeRow(identity),
] as const;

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
      command: identity,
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

export function setupCommand(
  state: FrontDoorState,
  home: string | undefined,
  parsePath: PathBoundary,
  environment: Environment,
  options: {
    readonly mise?: MiseAdapter | undefined;
    readonly installTimeoutMilliseconds?: number | undefined;
  } = {},
) {
  const mise = options.mise ?? createMiseAdapter();
  return changing({
    identity,
    route: ["setup"],
    summary:
      "Get a fresh clone or worktree ready: install the pinned Bun with mise install --locked, run the doctor, then turbo run build test through the shared cache.",
    input: {
      arguments: [],
      options: [homeOption, rootOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: { programs: true },
    effectClass: "external",
    effects: ["mise.install-locked"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_SETUP_HELD",
    unresolvedCaseCause: "DOMAIN_SETUP_UNRESOLVED",
    stations: setupStations,
    run: async (input, context) => {
      const root = resolvedPathOf(resolve(input["--root"] ?? checkoutRoot));
      if (home === undefined)
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_STATE_HOME_UNSET" },
          { message: missingStateHomeMessage, data: null, effects: noChange },
        );
      const plan = planInstall(mise, root, environment);
      const { outcome, installResult } = await runInstallTransaction(
        state,
        context.state,
        mise,
        root,
        environment,
        plan,
        options.installTimeoutMilliseconds,
      );
      if (outcome.kind !== "ran")
        return context.result(
          { commandIdentity: identity, causeCode: refusalCause(outcome.kind) },
          {
            message: `Setup did not run for ${root}: ${outcome.kind}. ${refusalRepair(outcome.kind)}`,
            data: null,
            effects: noChange,
          },
        );
      const { proof } = outcome;
      if (proof.transactionState === "unchanged")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_SETUP_UNAVAILABLE" },
          {
            message: `Setup did not record the mise install for ${root}. ${unavailableRepair}`,
            data: null,
            effects: noChange,
          },
        );
      const installFailure = classifyInstallFailure(
        plan,
        installResult,
        proof.transactionState,
      );
      if (installFailure !== undefined)
        return context.result(
          { commandIdentity: identity, causeCode: installFailure.causeCode },
          { message: installFailure.message, data: null, transaction: proof },
        );

      const installOutcome = resolveInstallOutcome(plan, installResult);
      const report = await doctor(
        root,
        undefined,
        { home: input["--home"], environment },
        { mise },
      );
      const failed = report.results.find((result) => result.status === "FAIL");
      if (failed !== undefined)
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_SETUP_DOCTOR_STEP_FAILED",
          },
          {
            message: `Setup stopped at the doctor step: ${failed.check}: ${failed.detail}`,
            data: null,
            transaction: proof,
          },
        );

      const ran = await runTurboTasks(context.programs, parsePath, root, [
        "build",
        "test",
      ]);
      if (ran.kind !== "passed")
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_SETUP_TASKS_STEP_FAILED",
          },
          {
            message: formatTasksFailure(ran),
            data: null,
            transaction: proof,
          },
        );

      const warnings = collectWarnings(report.results, installOutcome);
      return context.result(
        { commandIdentity: identity, causeCode: completedSuccess },
        {
          message: `Ready.${warnings.join("")}`,
          data: { root, install: installOutcome, warnings: warnings.length },
          transaction: proof,
        },
      );
    },
  });
}
