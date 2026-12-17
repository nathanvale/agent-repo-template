import { commonCauses } from "agent-cli-kernel";
import type { CauseTable } from "agent-cli-kernel";

const refusedNext = {
  outcome: "refused",
  transactionState: "unchanged",
  failureClass: "domain",
  exitCode: 3,
  retryable: false,
  guidance: "next",
} as const;

const refusedHandoff = { ...refusedNext, guidance: "handoff" } as const;

const failedCompleted = {
  outcome: "failed",
  transactionState: "completed",
  failureClass: "domain",
  exitCode: 3,
  retryable: false,
  guidance: "handoff",
} as const;

const failedUnknown = {
  ...refusedHandoff,
  outcome: "failed",
  transactionState: "unknown",
} as const;

const doctorCauses = {
  DOMAIN_DOCTOR_CHECK_FAILED: {
    ...refusedNext,
    carriesData: true,
  },
} as const satisfies CauseTable;

export const pinCauses = {
  DOMAIN_PIN_KERNEL_PIN_UNREADABLE: refusedNext,
  DOMAIN_PIN_PLACES_DISAGREE: refusedNext,
  DOMAIN_PIN_KERNEL_COMMIT_UNREACHABLE: refusedNext,
  DOMAIN_PIN_KERNEL_COMMIT_BEFORE_CARRY_OUT: refusedNext,
  DOMAIN_PIN_KERNEL_HISTORY_UNREADABLE: refusedNext,
  DOMAIN_PIN_KERNEL_BRANCH_UNREADABLE: refusedNext,
  DOMAIN_PIN_KERNEL_REPOSITORY_MISSING: refusedNext,
  DOMAIN_PIN_KERNEL_COMMIT_ABBREVIATED: refusedNext,
  DOMAIN_PIN_KERNEL_COMMIT_MISSING: refusedNext,
  DOMAIN_PIN_KERNEL_OBJECT_FORMAT_UNSUPPORTED: refusedNext,
  DOMAIN_PIN_KERNEL_DECLARATION_MISSING: refusedNext,
  DOMAIN_PIN_KERNEL_DECLARATION_INVALID: refusedNext,
  DOMAIN_PIN_KERNEL_ENTRY_UNSUPPORTED: refusedNext,
  DOMAIN_PIN_TRIAL_FAILED: refusedNext,
  DOMAIN_PIN_TRIAL_STOPPED: refusedNext,
  DOMAIN_PIN_REPOSITORY_GIT_FAILED: refusedNext,
  DOMAIN_PIN_REPOSITORY_DIRTY: refusedNext,
  DOMAIN_PIN_REPOSITORY_INDEX_FLAGS: refusedNext,
  DOMAIN_PIN_REPOSITORY_INVALID: refusedNext,
  DOMAIN_PIN_REPOSITORY_PIN_MISSING: refusedNext,
  DOMAIN_PIN_REPOSITORY_CHECK_FAILED: failedCompleted,
  DOMAIN_PIN_REPOSITORY_BRANCH_EXISTS: refusedNext,
  DOMAIN_PIN_REPOSITORY_PIN_UNCHANGED: refusedNext,
  DOMAIN_PIN_POINTER_SKILL_UNREADABLE: refusedNext,
  DOMAIN_PIN_POINTER_SKILL_PATCH_UNREADABLE: refusedNext,
  DOMAIN_PIN_CHANGESET_INVALID: refusedNext,
  DOMAIN_PIN_CHANGESETS_UNREADABLE: refusedNext,
  DOMAIN_PIN_CHANGESET_CONFIG_INVALID: refusedNext,
  DOMAIN_PIN_CHANGESET_PACKAGE_MISSING: refusedNext,
  DOMAIN_PIN_CHANGESET_ADD_FAILED: failedCompleted,
  DOMAIN_PIN_CHANGESET_ADD_UNEXPECTED_FILES: failedCompleted,
  DOMAIN_PIN_CHANGESET_PREDATES_SWITCHOVER: refusedNext,
  DOMAIN_PIN_SYMLINK_ANCESTOR: refusedNext,
  DOMAIN_PIN_INVALID_UTF8: refusedNext,
  DOMAIN_PIN_UNREADABLE_FILE: refusedNext,
  DOMAIN_PIN_WORKTREE_STATUS_FAILED: refusedNext,
  DOMAIN_PIN_MOVE_HELD: refusedHandoff,
  DOMAIN_PIN_MOVE_UNRESOLVED: refusedHandoff,
  DOMAIN_PIN_STATE_UNAVAILABLE: refusedHandoff,
  DOMAIN_PIN_MOVE_FAILED_RESTORED: failedCompleted,
  DOMAIN_PIN_MOVE_FAILED_UNCHANGED: {
    outcome: "failed",
    transactionState: "unchanged",
    failureClass: "domain",
    exitCode: 3,
    retryable: false,
    guidance: "handoff",
  },
  DOMAIN_PIN_MOVE_FAILED_PARTIAL: {
    outcome: "failed",
    transactionState: "partially-completed",
    failureClass: "domain",
    exitCode: 3,
    retryable: false,
    guidance: "handoff",
  },
  DOMAIN_PIN_MOVE_FAILED_UNKNOWN: {
    outcome: "failed",
    transactionState: "unknown",
    failureClass: "domain",
    exitCode: 3,
    retryable: false,
    guidance: "handoff",
  },
} as const satisfies CauseTable;

const frontDoorCauses = {
  DOMAIN_TASKS_FAILED: { ...refusedNext, carriesData: true },
  DOMAIN_PROGRAM_MISSING: refusedNext,
  DOMAIN_SETUP_DOCTOR_STEP_FAILED: failedCompleted,
  DOMAIN_SETUP_TASKS_STEP_FAILED: failedCompleted,
  DOMAIN_SETUP_INSTALL_FAILED: failedUnknown,
  DOMAIN_SETUP_INSTALL_TIMED_OUT: failedUnknown,
  DOMAIN_SETUP_HELD: refusedHandoff,
  DOMAIN_SETUP_UNRESOLVED: refusedHandoff,
  DOMAIN_SETUP_UNAVAILABLE: refusedHandoff,
  DOMAIN_SETUP_UNCONFIRMED: failedUnknown,
  DOMAIN_CHANGESET_MISSING: refusedNext,
  DOMAIN_CHANGESET_UNREADABLE: refusedNext,
  DOMAIN_CHANGESET_ACTION_MISSING: refusedNext,
  DOMAIN_CHANGESETS_GIT_FAILED: refusedNext,
  DOMAIN_CHANGESETS_SCRATCH_FAILED: refusedNext,
  DOMAIN_RELEASE_AGE_WAIT_UNMET: { ...refusedNext, carriesData: true },
  DOMAIN_RELEASE_AGE_WAIT_CONFIG_UNREADABLE: refusedNext,
  DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE: refusedNext,
  DOMAIN_RELEASE_AGE_WAIT_REGISTRY_FAILED: {
    ...refusedNext,
    carriesData: true,
  },
  DOMAIN_RELEASE_AGE_WAIT_PUBLISH_TIME_MISSING: {
    ...refusedNext,
    carriesData: true,
  },
  DOMAIN_RELEASE_AGE_WAIT_GIT_FAILED: refusedNext,
  DOMAIN_COMMITS_RED: { ...refusedNext, carriesData: true },
  DOMAIN_COMMITS_MESSAGE_RED: { ...refusedNext, carriesData: true },
  DOMAIN_COMMITS_MESSAGE_MISSING: refusedNext,
  DOMAIN_COMMITS_NONE: { ...refusedNext, carriesData: true },
  DOMAIN_COMMITS_NOT_READY: { ...refusedNext, carriesData: true },
  DOMAIN_COMMITS_GIT_FAILED: { ...refusedNext, carriesData: true },
  DOMAIN_COMMITS_REVISION_MISSING: { ...refusedNext, carriesData: true },
  DOMAIN_COMMITS_STOPPED: { ...refusedNext, carriesData: true },
  DOMAIN_COMMIT_LABELS_BROKEN: { ...refusedNext, carriesData: true },
  DOMAIN_COMMIT_LABELS_GIT_FAILED: refusedNext,
  DOMAIN_COMMIT_LABELS_STAGED_UNREADABLE: refusedNext,
  DOMAIN_TEST_AREA_EMPTY: refusedNext,
  DOMAIN_TEST_AREA_SHARED: refusedNext,
  DOMAIN_TEST_AREA_UNKNOWN: { ...refusedNext, carriesData: true },
  DOMAIN_TEST_AREA_UNREADABLE: refusedNext,
  DOMAIN_TEST_AREA_NOT_READY: refusedNext,
  DOMAIN_TEST_AREA_FAILED: { ...refusedNext, carriesData: true },
  DOMAIN_PIN_REPORT_FAILED: refusedNext,
  DOMAIN_FAULT_REPLAY_UNKNOWN_ID: refusedNext,
  DOMAIN_FAULT_REPLAY_EMPTY: refusedNext,
  DOMAIN_FAULT_REPLAY_FAILED: { ...refusedNext, carriesData: true },
  DOMAIN_FAULT_REPLAY_INVALID: refusedNext,
  DOMAIN_PLANTED_FAULT_UNCHANGED: refusedNext,
  DOMAIN_PLANTED_FAULT_DUPLICATE: refusedNext,
  DOMAIN_PLANTED_FAULT_INVALID: refusedNext,
  DOMAIN_PLANTED_FAULT_HELD: refusedHandoff,
  DOMAIN_PLANTED_FAULT_UNRESOLVED: refusedHandoff,
  DOMAIN_PLANTED_FAULT_UNAVAILABLE: refusedHandoff,
  DOMAIN_PLANTED_FAULT_PARTIAL: {
    ...refusedHandoff,
    outcome: "failed",
    transactionState: "partially-completed",
  },
  DOMAIN_PLANTED_FAULT_UNCONFIRMED: {
    ...refusedHandoff,
    outcome: "failed",
    transactionState: "unknown",
  },
  DOMAIN_BOOTSTRAP_REFUSED: refusedNext,
  DOMAIN_BOOTSTRAP_HELD: refusedHandoff,
  DOMAIN_BOOTSTRAP_UNRESOLVED: refusedHandoff,
  DOMAIN_BOOTSTRAP_UNAVAILABLE: refusedHandoff,
  DOMAIN_BOOTSTRAP_UNCONFIRMED: {
    ...refusedHandoff,
    outcome: "failed",
    transactionState: "unknown",
  },
  DOMAIN_CLI_INVENTORY_REFUSED: { ...refusedNext, carriesData: true },
  DOMAIN_CLI_INVENTORY_UNREADABLE: { ...refusedNext, carriesData: true },
  DOMAIN_REPOSITORY_SETTINGS_DRIFT: { ...refusedNext, carriesData: true },
  DOMAIN_REPOSITORY_SETTINGS_NOT_AUTHENTICATED: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_PLAN_LIMIT: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_DUPLICATE_RULESET: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_CANDIDATE_RULESET: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_UNREADABLE_FIELD: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_MERGE_CONFLICT: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_UNMANAGED_RULES: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_READBACK_MISMATCH: {
    outcome: "failed",
    transactionState: "unknown",
    failureClass: "domain",
    exitCode: 3,
    retryable: false,
    guidance: "handoff",
  },
  DOMAIN_REPOSITORY_SETTINGS_APPLY_HELD: refusedHandoff,
  DOMAIN_REPOSITORY_SETTINGS_APPLY_UNRESOLVED: refusedHandoff,
  DOMAIN_REPOSITORY_SETTINGS_STATE_UNAVAILABLE: refusedHandoff,
  DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_PARTIAL: {
    outcome: "failed",
    transactionState: "partially-completed",
    failureClass: "domain",
    exitCode: 3,
    retryable: false,
    guidance: "handoff",
  },
  DOMAIN_REPOSITORY_SETTINGS_APPLY_FAILED_UNKNOWN: {
    outcome: "failed",
    transactionState: "unknown",
    failureClass: "domain",
    exitCode: 3,
    retryable: false,
    guidance: "handoff",
  },
  DOMAIN_REPOSITORY_SETTINGS_RULE_SUITES_FORBIDDEN: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN: refusedNext,
  DOMAIN_REPOSITORY_SETTINGS_API_FAILED: refusedNext,
} as const satisfies CauseTable;

const stateCauses = {
  DOMAIN_STATE_HOME_UNSET: refusedNext,
  SUCCESS_STOP_HOOK_STEPPED_ASIDE: { ...commonCauses.SUCCESS_COMPLETED },
  DOMAIN_STOP_HOOK_BLOCKED: failedCompleted,
  DOMAIN_STOP_HOOK_PROGRAM_MISSING: failedCompleted,
  DOMAIN_STOP_HOOK_HELD: refusedHandoff,
  DOMAIN_STOP_HOOK_UNRESOLVED: refusedHandoff,
  DOMAIN_STOP_HOOK_UNAVAILABLE: refusedHandoff,
  DOMAIN_STOP_HOOK_UNCONFIRMED: {
    ...refusedHandoff,
    outcome: "failed",
    transactionState: "unknown",
  },
} as const satisfies CauseTable;

const flakyTestsCauses = {
  DOMAIN_FLAKY_TESTS_NEW: { ...refusedNext, carriesData: true },
  DOMAIN_FLAKY_TESTS_REASON_MISSING: { ...refusedNext, carriesData: true },
  DOMAIN_FLAKY_TESTS_SCOPE_MISSING: refusedNext,
  DOMAIN_FLAKY_TESTS_RUN_FAILED: refusedNext,
  DOMAIN_FLAKY_TESTS_PACKAGE_UNKNOWN: refusedNext,
  DOMAIN_FLAKY_TESTS_FILE_UNREADABLE: refusedNext,
  DOMAIN_FLAKY_TESTS_HELD: refusedHandoff,
  DOMAIN_FLAKY_TESTS_UNRESOLVED: refusedHandoff,
  DOMAIN_FLAKY_TESTS_UNAVAILABLE: refusedHandoff,
  DOMAIN_FLAKY_TESTS_UNCONFIRMED: {
    ...refusedHandoff,
    outcome: "failed",
    transactionState: "unknown",
  },
} as const satisfies CauseTable;

const sourceLayoutCauses = {
  DOMAIN_PATHS_NAMING_INVALID_PATH: refusedNext,
  DOMAIN_PATHS_NAMING_GIT_FAILED: refusedNext,
  DOMAIN_MOVE_UNCHANGED_GIT_FAILED: refusedNext,
  DOMAIN_MOVE_UNCHANGED_FOLD_REFUSED: refusedNext,
  DOMAIN_MOVE_UNCHANGED_CHANGED: { ...refusedNext, carriesData: true },
} as const satisfies CauseTable;

export type PinCauseCode = keyof typeof pinCauses;

export const cliCauses = {
  ...commonCauses,
  ...doctorCauses,
  ...pinCauses,
  ...frontDoorCauses,
  ...stateCauses,
  ...flakyTestsCauses,
  ...sourceLayoutCauses,
} as const satisfies CauseTable;

function isPinCauseCode(value: string): value is PinCauseCode {
  return Object.hasOwn(pinCauses, value);
}

export function pinCauseCode(rawCode: string): PinCauseCode | undefined {
  const normalized = rawCode.replace(/^pin_/, "").toUpperCase();
  const candidate = `DOMAIN_PIN_${normalized}`;
  return isPinCauseCode(candidate) ? candidate : undefined;
}
