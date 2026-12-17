import type { commonCauses } from "agent-cli-kernel";
import { changing, station } from "agent-cli-kernel";
import type { Refusal } from "agent-cli-kernel/addons/state";
import {
  generatedRepositoryReady,
  installStagedBootstrap,
  planBootstrapOnKernel,
  removeBootstrapStaging,
  stageBootstrapPlan,
} from "./bootstrap.ts";
import { cliCauses } from "../shared/causes.ts";
import { CliError } from "../shared/cli-error.ts";
import { FRONT_DOOR_PACKAGE_OPTION, layoutOf } from "../shared/layout.ts";
import { noChange, readOnlyDefaults } from "../shared/command-words.ts";
import {
  type FrontDoorState,
  missingStateHomeMessage,
  missingStateHomeRow,
  pendingStep,
  refusalCauseText,
  resolvedPathOf,
  stateHomeVariable,
  stateRefusalRepair,
} from "../shared/state-home.ts";

const completed =
  "SUCCESS_COMPLETED" as const satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.bootstrap";
const refusalRepair =
  "fix the destination, source packet, repository name or kernel repository named above, then run bun run bootstrap again.";
const pendingRepair =
  "run bun run pending to see the unfinished change and its operation id";
const heldRepair = `Repair: ${pendingRepair}, wait for the other bootstrap to end, then run bun run bootstrap again.`;
const unresolvedRepair = `Repair: ${pendingRepair}, and check that destination folder by hand. That destination stays blocked until a qualified close exists.`;
const unavailableRepair = `Repair: check that the state folder the message names (${stateHomeVariable}) is a writable folder (bun run pending lists what it holds), then run bun run bootstrap again.`;
const corruptRepair = `Repair: inspect the state folder (${stateHomeVariable}) with bun run pending and repair or remove the corrupt entry before running bun run bootstrap again.`;
const unconfirmedRepair = `Repair: ${pendingRepair}, and check the destination folder by hand. That destination stays blocked until a qualified close exists.`;

const pathValue = {
  kind: "string",
  minLength: 1,
  maxLength: 4096,
  choices: null,
  pattern: null,
} as const;

function handoff(reason: string) {
  return {
    handoff: { owner: "human", reason, inspect: [pendingStep] },
  } as const;
}

function refusalCause(kind: string) {
  if (kind === "held-lock") return "DOMAIN_BOOTSTRAP_HELD" as const;
  if (kind === "unresolved-case") return "DOMAIN_BOOTSTRAP_UNRESOLVED" as const;
  return "DOMAIN_BOOTSTRAP_UNAVAILABLE" as const;
}

const bootstrapStateRepairs = {
  held: heldRepair,
  unresolved: unresolvedRepair,
  corrupt: corruptRepair,
  unavailable: unavailableRepair,
} as const;

function refusalRepairText(outcome: Refusal): string {
  return stateRefusalRepair(outcome, bootstrapStateRepairs);
}

function errorDetail(error: unknown): string {
  if (error === undefined) return "";
  const text =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "unknown error";
  return ` (${text})`;
}

function bootstrapOutcome(
  outcome: Awaited<ReturnType<FrontDoorState["transaction"]>>,
  destination: string,
  result: Awaited<ReturnType<typeof installStagedBootstrap>> | undefined,
  stagingError: unknown,
  installError: unknown,
) {
  if (stagingError !== undefined)
    return {
      causeCode: "DOMAIN_BOOTSTRAP_REFUSED" as const,
      message: formatError(stagingError),
      unchanged: true as const,
    };
  if (outcome.kind !== "ran")
    return {
      causeCode: refusalCause(outcome.kind),
      message: `Bootstrap did not start for ${destination}: ${refusalCauseText(outcome)}. ${refusalRepairText(outcome)}`,
      unchanged: true as const,
    };
  if (outcome.proof.transactionState === "unchanged")
    return {
      causeCode: "DOMAIN_BOOTSTRAP_UNAVAILABLE" as const,
      message: `Bootstrap did not start for ${destination}. ${unavailableRepair}`,
      unchanged: true as const,
    };
  if (outcome.proof.transactionState !== "completed" || result === undefined)
    return {
      causeCode: "DOMAIN_BOOTSTRAP_UNCONFIRMED" as const,
      message: `Bootstrap could not confirm the generated repository at ${destination}${errorDetail(installError)}. ${unconfirmedRepair}`,
      unchanged: false as const,
      proof: outcome.proof,
    };
  return {
    causeCode: completed,
    message: `Created a repository at ${result.destination}, with the kernel at the template's Pin.`,
    unchanged: false as const,
    proof: outcome.proof,
    result,
  };
}

function formatError(error: unknown): string {
  if (error instanceof CliError)
    return `${error.message}. Repair: ${error.repair}`;
  if (error instanceof Error)
    return error.message.includes("Repair:")
      ? error.message
      : `${error.message} Repair: ${refusalRepair}`;
  return `${String(error)} Repair: ${refusalRepair}`;
}

export function bootstrapCommand(
  state: FrontDoorState,
  home: string | undefined,
) {
  return changing({
    identity,
    route: ["bootstrap"],
    summary:
      "Create a Bun TypeScript repository with the kernel at the template's Pin, its kernel lockfile and pointer skills.",
    input: {
      arguments: [],
      options: [
        {
          name: "--destination",
          aliases: [],
          summary: "Empty or absent folder path for the new repository.",
          required: true,
          repeatable: false,
          value: pathValue,
        },
        {
          name: "--source-packet",
          aliases: [],
          summary: "Source packet path (absolute or ~/) or HTTP(S) URL.",
          required: true,
          repeatable: false,
          value: pathValue,
        },
        {
          name: "--name",
          aliases: [],
          summary:
            "Lowercase npm-compatible repository name (defaults to the destination folder name).",
          required: false,
          repeatable: false,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 256,
            choices: null,
            pattern: null,
          },
        },
        {
          name: FRONT_DOOR_PACKAGE_OPTION,
          aliases: [],
          summary:
            "Write a Workspace repository whose Front door package is this packages/NAME folder (defaults to one package).",
          required: false,
          repeatable: false,
          value: pathValue,
        },
      ],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    effectClass: "repository-local",
    effects: ["bootstrap.create"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_BOOTSTRAP_HELD",
    unresolvedCaseCause: "DOMAIN_BOOTSTRAP_UNRESOLVED",
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: completed,
        trigger: "The generated repository was created at the destination.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "The destination folder holds the generated repository files.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_BOOTSTRAP_REFUSED",
        trigger:
          "The destination, source packet, name, kernel repository or kernel lockfile failed validation.",
        guidance: {
          next: { kind: "instruction", text: `Repair: ${refusalRepair}` },
        },
        repairAction: `Repair: ${refusalRepair}`,
        independentObservable:
          "Bootstrap refused the input or could not read the kernel pin or lockfile.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_BOOTSTRAP_HELD",
        trigger: "Another bootstrap for this destination is running.",
        guidance: handoff("Another bootstrap for this destination is running."),
        repairAction: heldRepair,
        independentObservable: "The state add-on refused with held-lock.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_BOOTSTRAP_UNRESOLVED",
        trigger: "An earlier bootstrap for this destination never finished.",
        guidance: handoff(
          "An earlier bootstrap for this destination never finished.",
        ),
        repairAction: unresolvedRepair,
        independentObservable: "The state add-on refused with unresolved-case.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_BOOTSTRAP_UNAVAILABLE",
        trigger: "The state folder cannot take a change.",
        guidance: handoff("The state folder cannot take a change."),
        repairAction: unavailableRepair,
        independentObservable: "The state add-on refused the transaction.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_BOOTSTRAP_UNCONFIRMED",
        trigger:
          "Creating the repository failed or its files could not be read back.",
        guidance: handoff(
          "The generated repository at the destination is not confirmed.",
        ),
        repairAction: unconfirmedRepair,
        independentObservable:
          "The bootstrap.create record did not confirm every generated file.",
      }),
      missingStateHomeRow(identity),
    ],
    run: async (input, context) => {
      if (home === undefined)
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_STATE_HOME_UNSET" },
          { message: missingStateHomeMessage, data: null, effects: noChange },
        );
      let plan: Awaited<ReturnType<typeof planBootstrapOnKernel>>;
      try {
        plan = await planBootstrapOnKernel({
          destination: input["--destination"],
          sourcePacket: input["--source-packet"],
          name: input["--name"],
          json: false,
          layout: layoutOf(input[FRONT_DOOR_PACKAGE_OPTION]),
        });
      } catch (error) {
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_BOOTSTRAP_REFUSED" },
          { message: formatError(error), data: null, effects: noChange },
        );
      }
      const scopeKey = resolvedPathOf(plan.destination);
      let result:
        | Awaited<ReturnType<typeof installStagedBootstrap>>
        | undefined;
      let stagingError: unknown;
      let installError: unknown;
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: { resources: [{ resource: "destination", key: scopeKey }] },
          facts: { destination: plan.destination, name: plan.name },
        },
        async (transaction) => {
          let staged: Awaited<ReturnType<typeof stageBootstrapPlan>>;
          try {
            staged = await stageBootstrapPlan(plan);
          } catch (error) {
            stagingError = error;
            return;
          }
          try {
            await transaction.record(
              "bootstrap.create",
              async () => {
                try {
                  result = await installStagedBootstrap(staged);
                } catch (error) {
                  installError = error;
                  throw error;
                }
              },
              () => {
                const created = result;
                return Promise.resolve(
                  created !== undefined &&
                    generatedRepositoryReady(created.destination),
                );
              },
            );
          } finally {
            await removeBootstrapStaging(staged.staging);
          }
        },
      );
      const classified = bootstrapOutcome(
        outcome,
        plan.destination,
        result,
        stagingError,
        installError,
      );
      if (classified.unchanged)
        return context.result(
          { commandIdentity: identity, causeCode: classified.causeCode },
          { message: classified.message, data: null, effects: noChange },
        );
      if (classified.causeCode === completed)
        return context.result(
          { commandIdentity: identity, causeCode: completed },
          {
            message: classified.message,
            data: {
              destination: classified.result.destination,
              generatedFiles: classified.result.generatedFiles,
              runId: classified.result.runId,
              schemaVersion: classified.result.schemaVersion,
              sourcePacket: classified.result.sourcePacket,
              status: classified.result.status,
            },
            transaction: classified.proof,
          },
        );
      return context.result(
        { commandIdentity: identity, causeCode: classified.causeCode },
        {
          message: classified.message,
          data: null,
          transaction: classified.proof,
        },
      );
    },
  });
}
