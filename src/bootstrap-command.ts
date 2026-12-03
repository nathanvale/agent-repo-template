import { existsSync } from "node:fs";
import { join } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { changing, station } from "agent-cli-kernel";
import type { Refusal } from "agent-cli-kernel/addons/state";
import { planBootstrapOnKernel, runBootstrapPlan } from "./bootstrap.ts";
import { cliCauses } from "./causes.ts";
import { CliError } from "./cli-error.ts";
import { noChange, readOnlyDefaults } from "./command-words.ts";
import { TEMPLATE_JSON_FILE } from "./recipe.ts";
import {
  type FrontDoorState,
  missingStateHomeMessage,
  missingStateHomeRow,
  pendingStep,
  resolvedPathOf,
  stateHomeVariable,
} from "./state-home.ts";

const completed = "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses;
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

function refusalCauseText(outcome: Refusal): string {
  if (outcome.kind !== "unavailable") return outcome.kind;
  return outcome.detail === undefined
    ? `${outcome.kind} (${outcome.reason})`
    : `${outcome.kind} (${outcome.reason}: ${outcome.detail})`;
}

function refusalRepairText(outcome: Refusal): string {
  if (outcome.kind === "held-lock") return heldRepair;
  if (outcome.kind === "unresolved-case") return unresolvedRepair;
  if (outcome.kind === "unavailable" && outcome.reason === "store-corrupt")
    return corruptRepair;
  return unavailableRepair;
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
        guidance: { next: { kind: "instruction", text: refusalRepair } },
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
        });
      } catch (error) {
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_BOOTSTRAP_REFUSED" },
          { message: formatError(error), data: null, effects: noChange },
        );
      }
      const scopeKey = resolvedPathOf(plan.destination);
      let result: Awaited<ReturnType<typeof runBootstrapPlan>> | undefined;
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: { resources: [{ resource: "destination", key: scopeKey }] },
          facts: { destination: plan.destination, name: plan.name },
        },
        async (transaction) => {
          await transaction.record(
            "bootstrap.create",
            async () => {
              result = await runBootstrapPlan(plan);
            },
            () => {
              const created = result;
              return Promise.resolve(
                created !== undefined &&
                  existsSync(join(created.destination, "package.json")) &&
                  existsSync(join(created.destination, TEMPLATE_JSON_FILE)),
              );
            },
          );
        },
      );
      if (outcome.kind !== "ran")
        return context.result(
          { commandIdentity: identity, causeCode: refusalCause(outcome.kind) },
          {
            message: `Bootstrap did not start for ${plan.destination}: ${refusalCauseText(outcome)}. ${refusalRepairText(outcome)}`,
            data: null,
            effects: noChange,
          },
        );
      if (outcome.proof.transactionState === "unchanged")
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_BOOTSTRAP_UNAVAILABLE",
          },
          {
            message: `Bootstrap did not start for ${plan.destination}. ${unavailableRepair}`,
            data: null,
            effects: noChange,
          },
        );
      if (
        outcome.proof.transactionState !== "completed" ||
        result === undefined
      )
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_BOOTSTRAP_UNCONFIRMED",
          },
          {
            message: `Bootstrap could not confirm the generated repository at ${plan.destination}. ${unconfirmedRepair}`,
            data: null,
            transaction: outcome.proof,
          },
        );
      return context.result(
        { commandIdentity: identity, causeCode: completed },
        {
          message: `Created a repository at ${result.destination}, with the kernel at the template's Pin.`,
          data: {
            destination: result.destination,
            generatedFiles: result.generatedFiles,
            runId: result.runId,
            schemaVersion: result.schemaVersion,
            sourcePacket: result.sourcePacket,
            status: result.status,
          },
          transaction: outcome.proof,
        },
      );
    },
  });
}
