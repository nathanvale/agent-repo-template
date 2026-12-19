import { changing, command } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { noChange, rootOption } from "../shared/command-words.ts";
import {
  applyIdentity,
  applyStations,
  completed,
  inspectIdentity,
  inspectStations,
} from "./apply-causes.ts";
import type { SettingsSeam } from "./github-seam.ts";
import {
  executeRepoSettingsApply,
  executeRepoSettingsInspect,
  fixturesOption,
  repoOption,
} from "./repository-settings.ts";

const planOption = {
  name: "--plan",
  aliases: [],
  summary:
    "Compare live GitHub settings with repository-settings.json without writing.",
  required: false,
  repeatable: false,
  value: null,
} as const;

const explainOption = {
  name: "--explain",
  aliases: [],
  summary:
    "Print recent failed rule-suite evaluations explaining refused pushes or merges.",
  required: false,
  repeatable: false,
  value: null,
} as const;

const allowRemoveUnmanagedRulesOption = {
  name: "--allow-remove-unmanaged-rules",
  aliases: [],
  summary:
    "Acknowledge removing unmanaged rule types from the live ruleset during apply.",
  required: false,
  repeatable: false,
  value: null,
} as const;

const allowRemoveUnmanagedLabelsOption = {
  name: "--allow-remove-unmanaged-labels",
  aliases: [],
  summary:
    "Plan and apply removing live labels that repository-settings.json does not declare.",
  required: false,
  repeatable: false,
  value: null,
} as const;

export function repoSettingsCommand(seamOverride?: SettingsSeam) {
  return command({
    identity: inspectIdentity,
    route: ["repo-settings"],
    summary:
      "Plan or explain a repository's GitHub settings and default-branch ruleset from repository-settings.json.",
    input: {
      arguments: [],
      options: [
        planOption,
        explainOption,
        rootOption,
        repoOption,
        fixturesOption,
        allowRemoveUnmanagedLabelsOption,
      ],
      constraints: [{ kind: "exclusive", members: ["--plan", "--explain"] }],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [...inspectStations],
    run: async (input, context) => {
      const outcome = await executeRepoSettingsInspect(input, seamOverride);
      return context.result(
        { commandIdentity: inspectIdentity, causeCode: outcome.causeCode },
        {
          message: outcome.message,
          data: outcome.data,
          effects: noChange,
          ...(outcome.bindings === undefined
            ? {}
            : { bindings: outcome.bindings }),
        },
      );
    },
  });
}

export function repoSettingsApplyCommand(
  state: ReturnType<typeof stateAddon>,
  seamOverride?: SettingsSeam,
) {
  return changing({
    identity: applyIdentity,
    route: ["repo-settings", "apply"],
    summary:
      "Apply the planned GitHub settings changes, then read back and verify.",
    input: {
      arguments: [],
      options: [
        rootOption,
        repoOption,
        fixturesOption,
        allowRemoveUnmanagedRulesOption,
        allowRemoveUnmanagedLabelsOption,
      ],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    effectClass: "external",
    effects: ["repository-settings.apply"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_REPOSITORY_SETTINGS_APPLY_HELD",
    unresolvedCaseCause: "DOMAIN_REPOSITORY_SETTINGS_APPLY_UNRESOLVED",
    stations: [...applyStations],
    run: async (input, context) => {
      const outcome = await executeRepoSettingsApply(
        state,
        context.state,
        input,
        seamOverride,
      );
      if (outcome.kind === "unchanged") {
        return context.result(
          { commandIdentity: applyIdentity, causeCode: outcome.causeCode },
          {
            message: outcome.message,
            data: null,
            effects: noChange,
            ...(outcome.bindings === undefined
              ? {}
              : { bindings: outcome.bindings }),
          },
        );
      }
      if (outcome.kind === "completed") {
        return context.result(
          { commandIdentity: applyIdentity, causeCode: completed },
          {
            message: outcome.message,
            data: outcome.data,
            transaction: outcome.transaction,
          },
        );
      }
      return context.result(
        { commandIdentity: applyIdentity, causeCode: outcome.causeCode },
        {
          message: outcome.message,
          data: null,
          transaction: outcome.transaction,
          bindings: outcome.bindings,
        },
      );
    },
  });
}
