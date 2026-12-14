import type { commonCauses } from "agent-cli-kernel";
import { changing, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import {
  homeOption,
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import type { PathBoundary } from "../shared/programs.ts";
import {
  type FrontDoorState,
  missingStateHomeMessage,
  missingStateHomeRow,
  pendingStep,
} from "../shared/state-home.ts";
import {
  doctorRepair,
  type Environment,
  executeSetup,
  heldRepair,
  installFailedRepair,
  installTimedOutRepair,
  type SetupCommandOptions,
  setupIdentity,
  tasksRepair,
  unavailableRepair,
  unconfirmedRepair,
  unresolvedRepair,
} from "./setup.ts";

const completedSuccess =
  "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses;

const noTasksOption = {
  name: "--no-tasks",
  aliases: [],
  summary:
    "Install the pinned Bun and run the doctor, skipping turbo run build test.",
  required: false,
  repeatable: false,
  value: null,
} as const;

function handoff(reason: string) {
  return {
    handoff: { owner: "human", reason, inspect: [pendingStep] },
  } as const;
}

const setupStations = [
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: setupIdentity,
    causeCode: completedSuccess,
    trigger:
      "The pinned Bun is installed (or already present, or mise is missing with a warning), the doctor passed, and either --no-tasks skipped turbo run build test or turbo run build test exited 0.",
    guidance: { next: { kind: "done" } },
    repairAction: null,
    independentObservable:
      "Doctor passed, and turbo run build test either ran and passed or was skipped by --no-tasks.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: setupIdentity,
    causeCode: "DOMAIN_SETUP_DOCTOR_STEP_FAILED",
    trigger: "The doctor step reported a failed check.",
    guidance: handoff("The doctor reported a failed check."),
    repairAction: `Repair: ${doctorRepair}`,
    independentObservable: "bun run doctor reports a failed check.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: setupIdentity,
    causeCode: "DOMAIN_SETUP_TASKS_STEP_FAILED",
    trigger: "turbo run build test failed or could not start.",
    guidance: handoff("turbo run build test failed."),
    repairAction: `Repair: ${tasksRepair}`,
    independentObservable: "turbo run build test exited non-zero.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: setupIdentity,
    causeCode: "DOMAIN_SETUP_INSTALL_FAILED",
    trigger: "mise install --locked exited non-zero.",
    guidance: handoff("mise install --locked failed."),
    repairAction: `Repair: ${installFailedRepair}`,
    independentObservable: "mise install --locked exited non-zero.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: setupIdentity,
    causeCode: "DOMAIN_SETUP_INSTALL_TIMED_OUT",
    trigger: "mise install --locked exceeded its timeout limit.",
    guidance: handoff("mise install --locked timed out."),
    repairAction: `Repair: ${installTimedOutRepair}`,
    independentObservable: "mise install --locked timed out and was stopped.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: setupIdentity,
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
    commandIdentity: setupIdentity,
    causeCode: "DOMAIN_SETUP_HELD",
    trigger: "Another setup run for this checkout holds the state lock.",
    guidance: handoff("Another setup run for this checkout is in progress."),
    repairAction: heldRepair,
    independentObservable: "The state add-on refused with held-lock.",
  }),
  station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: setupIdentity,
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
    commandIdentity: setupIdentity,
    causeCode: "DOMAIN_SETUP_UNAVAILABLE",
    trigger: "The state folder cannot record a setup transaction.",
    guidance: handoff("The state folder is unavailable."),
    repairAction: unavailableRepair,
    independentObservable: "The state add-on refused the transaction.",
  }),
  missingStateHomeRow(setupIdentity),
] as const;

export function setupCommand(
  state: FrontDoorState,
  home: string | undefined,
  parsePath: PathBoundary,
  environment: Environment,
  options: SetupCommandOptions = {},
) {
  return changing({
    identity: setupIdentity,
    route: ["setup"],
    summary:
      "Get a fresh clone or worktree ready: install the pinned Bun with mise install --locked, run the doctor, then turbo run build test through the shared cache.",
    input: {
      arguments: [],
      options: [homeOption, rootOption, noTasksOption],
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
      if (home === undefined)
        return context.result(
          {
            commandIdentity: setupIdentity,
            causeCode: "DOMAIN_STATE_HOME_UNSET",
          },
          { message: missingStateHomeMessage, data: null, effects: noChange },
        );
      const outcome = await executeSetup({
        state,
        stateCap: context.state,
        programs: context.programs,
        parsePath,
        environment,
        input,
        options,
      });
      if (outcome.kind === "unchanged")
        return context.result(
          { commandIdentity: setupIdentity, causeCode: outcome.causeCode },
          { message: outcome.message, data: null, effects: noChange },
        );
      if (outcome.kind === "failed")
        return context.result(
          { commandIdentity: setupIdentity, causeCode: outcome.causeCode },
          {
            message: outcome.message,
            data: null,
            transaction: outcome.transaction,
          },
        );
      return context.result(
        { commandIdentity: setupIdentity, causeCode: completedSuccess },
        {
          message: outcome.message,
          data: outcome.data,
          transaction: outcome.transaction,
        },
      );
    },
  });
}
