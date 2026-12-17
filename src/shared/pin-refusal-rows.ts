import { station } from "agent-cli-kernel";
import { cliCauses } from "./causes.ts";
import {
  type PinRefusalCause,
  pinRefusalDefinitions,
} from "./pin-refusal-definitions.ts";

export const pinVerifyIdentity = "bun-typescript-template.pin.verify" as const;
export const pinPlanIdentity = "bun-typescript-template.pin.plan" as const;
export const pinMoveIdentity = "bun-typescript-template.pin.move" as const;

export const pinCauseDefaults = {
  retryDelayPolicy: { kind: "none" },
  reachability: "required",
  unreachableRationale: null,
} as const;

const inspectPinState = {
  owner: "operator",
  reason: "Inspect the repository and pin state before retrying pin move.",
  inspect: [
    {
      kind: "instruction",
      text: "Run bun run pin:verify and check git status.",
    },
  ],
} as const;

const inspectUnresolvedPinState = {
  owner: "operator",
  reason:
    "An earlier pin move never finished; the repository stays blocked for pin move until a qualified close exists.",
  inspect: [
    {
      kind: "instruction",
      text: "Check git status, any pin-move/<commit> branches, and bun run pin:verify by hand.",
    },
  ],
} as const;

function refusalFields<const Identity extends string>(
  identity: Identity,
  causeCode: PinRefusalCause,
) {
  const def = pinRefusalDefinitions[causeCode];
  return {
    ...pinCauseDefaults,
    commandIdentity: identity,
    trigger: def.trigger,
    repairAction: def.repair,
    guidance: { next: { kind: "instruction", text: def.repair } },
    independentObservable: `${identity}:${causeCode.toLowerCase()}`,
  } as const;
}

function restoredFailureFields<const Identity extends string>(
  identity: Identity,
  causeCode: PinRefusalCause,
) {
  const def = pinRefusalDefinitions[causeCode];
  return {
    ...pinCauseDefaults,
    commandIdentity: identity,
    trigger: def.trigger,
    repairAction: def.repair,
    guidance: { handoff: inspectPinState },
    independentObservable: `${identity}:${causeCode.toLowerCase()}`,
  } as const;
}

export function verifyRefusalRows<const Identity extends string>(
  identity: Identity,
) {
  return [
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_PIN_UNREADABLE"),
      causeCode: "DOMAIN_PIN_KERNEL_PIN_UNREADABLE",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_PLACES_DISAGREE"),
      causeCode: "DOMAIN_PIN_PLACES_DISAGREE",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_COMMIT_UNREACHABLE"),
      causeCode: "DOMAIN_PIN_KERNEL_COMMIT_UNREACHABLE",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_COMMIT_BEFORE_CARRY_OUT"),
      causeCode: "DOMAIN_PIN_KERNEL_COMMIT_BEFORE_CARRY_OUT",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_HISTORY_UNREADABLE"),
      causeCode: "DOMAIN_PIN_KERNEL_HISTORY_UNREADABLE",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_BRANCH_UNREADABLE"),
      causeCode: "DOMAIN_PIN_KERNEL_BRANCH_UNREADABLE",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_REPOSITORY_MISSING"),
      causeCode: "DOMAIN_PIN_KERNEL_REPOSITORY_MISSING",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_COMMIT_ABBREVIATED"),
      causeCode: "DOMAIN_PIN_KERNEL_COMMIT_ABBREVIATED",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_COMMIT_MISSING"),
      causeCode: "DOMAIN_PIN_KERNEL_COMMIT_MISSING",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_OBJECT_FORMAT_UNSUPPORTED"),
      causeCode: "DOMAIN_PIN_KERNEL_OBJECT_FORMAT_UNSUPPORTED",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_DECLARATION_MISSING"),
      causeCode: "DOMAIN_PIN_KERNEL_DECLARATION_MISSING",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_DECLARATION_INVALID"),
      causeCode: "DOMAIN_PIN_KERNEL_DECLARATION_INVALID",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_KERNEL_ENTRY_UNSUPPORTED"),
      causeCode: "DOMAIN_PIN_KERNEL_ENTRY_UNSUPPORTED",
    }),
  ] as const;
}

export function planRefusalRows<const Identity extends string>(
  identity: Identity,
) {
  return [
    ...verifyRefusalRows(identity),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_REPOSITORY_GIT_FAILED"),
      causeCode: "DOMAIN_PIN_REPOSITORY_GIT_FAILED",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_REPOSITORY_INVALID"),
      causeCode: "DOMAIN_PIN_REPOSITORY_INVALID",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_REPOSITORY_PIN_MISSING"),
      causeCode: "DOMAIN_PIN_REPOSITORY_PIN_MISSING",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_CHANGESET_INVALID"),
      causeCode: "DOMAIN_PIN_CHANGESET_INVALID",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_CHANGESETS_UNREADABLE"),
      causeCode: "DOMAIN_PIN_CHANGESETS_UNREADABLE",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_CHANGESET_CONFIG_INVALID"),
      causeCode: "DOMAIN_PIN_CHANGESET_CONFIG_INVALID",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_CHANGESET_PACKAGE_MISSING"),
      causeCode: "DOMAIN_PIN_CHANGESET_PACKAGE_MISSING",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_CHANGESET_PREDATES_SWITCHOVER"),
      causeCode: "DOMAIN_PIN_CHANGESET_PREDATES_SWITCHOVER",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_SYMLINK_ANCESTOR"),
      causeCode: "DOMAIN_PIN_SYMLINK_ANCESTOR",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_INVALID_UTF8"),
      causeCode: "DOMAIN_PIN_INVALID_UTF8",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_UNREADABLE_FILE"),
      causeCode: "DOMAIN_PIN_UNREADABLE_FILE",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_WORKTREE_STATUS_FAILED"),
      causeCode: "DOMAIN_PIN_WORKTREE_STATUS_FAILED",
    }),
  ] as const;
}

export function moveRefusalRows<const Identity extends string>(
  identity: Identity,
) {
  return [
    ...planRefusalRows(identity),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_TRIAL_FAILED"),
      causeCode: "DOMAIN_PIN_TRIAL_FAILED",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_TRIAL_STOPPED"),
      causeCode: "DOMAIN_PIN_TRIAL_STOPPED",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_REPOSITORY_DIRTY"),
      causeCode: "DOMAIN_PIN_REPOSITORY_DIRTY",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_REPOSITORY_INDEX_FLAGS"),
      causeCode: "DOMAIN_PIN_REPOSITORY_INDEX_FLAGS",
    }),
    station(cliCauses, {
      ...restoredFailureFields(identity, "DOMAIN_PIN_REPOSITORY_CHECK_FAILED"),
      causeCode: "DOMAIN_PIN_REPOSITORY_CHECK_FAILED",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_REPOSITORY_BRANCH_EXISTS"),
      causeCode: "DOMAIN_PIN_REPOSITORY_BRANCH_EXISTS",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_REPOSITORY_PIN_UNCHANGED"),
      causeCode: "DOMAIN_PIN_REPOSITORY_PIN_UNCHANGED",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_POINTER_SKILL_UNREADABLE"),
      causeCode: "DOMAIN_PIN_POINTER_SKILL_UNREADABLE",
    }),
    station(cliCauses, {
      ...refusalFields(identity, "DOMAIN_PIN_POINTER_SKILL_PATCH_UNREADABLE"),
      causeCode: "DOMAIN_PIN_POINTER_SKILL_PATCH_UNREADABLE",
    }),
    station(cliCauses, {
      ...restoredFailureFields(identity, "DOMAIN_PIN_CHANGESET_ADD_FAILED"),
      causeCode: "DOMAIN_PIN_CHANGESET_ADD_FAILED",
    }),
    station(cliCauses, {
      ...restoredFailureFields(
        identity,
        "DOMAIN_PIN_CHANGESET_ADD_UNEXPECTED_FILES",
      ),
      causeCode: "DOMAIN_PIN_CHANGESET_ADD_UNEXPECTED_FILES",
    }),
  ] as const;
}

export function moveStateRows() {
  return [
    station(cliCauses, {
      ...pinCauseDefaults,
      commandIdentity: pinMoveIdentity,
      causeCode: "DOMAIN_PIN_MOVE_HELD",
      trigger: "Another pin move process is changing this target now.",
      repairAction:
        "Run bun run pending to see the other pin move, wait for it to finish, then try again.",
      guidance: { handoff: inspectPinState },
      independentObservable: `${pinMoveIdentity}:held`,
    }),
    station(cliCauses, {
      ...pinCauseDefaults,
      commandIdentity: pinMoveIdentity,
      causeCode: "DOMAIN_PIN_MOVE_UNRESOLVED",
      trigger: "An earlier pin move on this target never finished.",
      repairAction:
        "Run bun run pending to see the unfinished pin move, then check git status, any pin-move/<commit> branches, and bun run pin:verify by hand. This repository stays blocked for pin move until a qualified close exists.",
      guidance: { handoff: inspectUnresolvedPinState },
      independentObservable: `${pinMoveIdentity}:unresolved`,
    }),
    station(cliCauses, {
      ...pinCauseDefaults,
      commandIdentity: pinMoveIdentity,
      causeCode: "DOMAIN_PIN_STATE_UNAVAILABLE",
      trigger: "The front door state folder cannot accept this change.",
      repairAction:
        "Check permissions on the state folder (TEMPLATE_STATE_HOME, or the XDG_STATE_HOME folder; bun run pending lists what it holds), then run bun run pin:move again.",
      guidance: { handoff: inspectPinState },
      independentObservable: `${pinMoveIdentity}:state-unavailable`,
    }),
    station(cliCauses, {
      ...pinCauseDefaults,
      commandIdentity: pinMoveIdentity,
      causeCode: "DOMAIN_PIN_MOVE_FAILED_RESTORED",
      trigger:
        "The pin move failed after starting writes and restored the starting branch and installed kernel.",
      repairAction:
        "Verify the restored branch and installed kernel with git status and bun run pin:verify, fix the failure reported in the message, then run bun run pin:move again.",
      guidance: { handoff: inspectPinState },
      independentObservable: `${pinMoveIdentity}:failed-restored`,
    }),
    station(cliCauses, {
      ...pinCauseDefaults,
      commandIdentity: pinMoveIdentity,
      causeCode: "DOMAIN_PIN_MOVE_FAILED_UNCHANGED",
      trigger: "The pin move failed before changing any tracked pin file.",
      repairAction:
        "Fix the failure reported in the message (no tracked pin file was changed), then run bun run pin:move again.",
      guidance: { handoff: inspectPinState },
      independentObservable: `${pinMoveIdentity}:failed-unchanged`,
    }),
    station(cliCauses, {
      ...pinCauseDefaults,
      commandIdentity: pinMoveIdentity,
      causeCode: "DOMAIN_PIN_MOVE_FAILED_PARTIAL",
      trigger: "The pin move failed after partial writes.",
      repairAction:
        "Inspect git status and run bun run pin:verify before retrying.",
      guidance: { handoff: inspectPinState },
      independentObservable: `${pinMoveIdentity}:failed-partial`,
    }),
    station(cliCauses, {
      ...pinCauseDefaults,
      commandIdentity: pinMoveIdentity,
      causeCode: "DOMAIN_PIN_MOVE_FAILED_UNKNOWN",
      trigger: "The pin move could not confirm whether its writes completed.",
      repairAction:
        "Run bun run pending to see the unconfirmed change, inspect git status and run bun run pin:verify before retrying.",
      guidance: { handoff: inspectPinState },
      independentObservable: `${pinMoveIdentity}:failed-unknown`,
    }),
  ] as const;
}
