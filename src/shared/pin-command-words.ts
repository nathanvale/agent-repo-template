export const pinNoChange = {
  completed: [],
  remaining: [],
  uncertain: [],
  inventoryComplete: true,
} as const;

const pinPathValue = {
  kind: "string",
  minLength: 1,
  maxLength: 4096,
  choices: null,
  pattern: null,
} as const;

export const commitArgument = {
  name: "commit",
  summary: "Full 40-character kernel commit identity.",
  required: true,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 128,
    choices: null,
    pattern: null,
  },
} as const;

export const kernelOption = {
  name: "--kernel",
  aliases: [],
  summary:
    "Path to the kernel repository clone. Defaults to the clone beside the template's main checkout, also from a linked worktree.",
  required: false,
  repeatable: false,
  value: pinPathValue,
} as const;

export const requiredRepositoryOption = {
  name: "--repository",
  aliases: [],
  summary: "Path to a generated repository checkout.",
  required: true,
  repeatable: false,
  value: pinPathValue,
} as const;

export const optionalRepositoryOption = {
  name: "--repository",
  aliases: [],
  summary:
    "Path to a generated repository checkout. Omit to move the template's own pin.",
  required: false,
  repeatable: false,
  value: pinPathValue,
} as const;

export const revisionValue = {
  kind: "string",
  minLength: 1,
  maxLength: 256,
  choices: null,
  pattern: null,
} as const;

export const verifyRefusalCauses = [
  "DOMAIN_PIN_KERNEL_PIN_UNREADABLE",
  "DOMAIN_PIN_PLACES_DISAGREE",
  "DOMAIN_PIN_KERNEL_COMMIT_UNREACHABLE",
  "DOMAIN_PIN_KERNEL_COMMIT_BEFORE_CARRY_OUT",
  "DOMAIN_PIN_KERNEL_HISTORY_UNREADABLE",
  "DOMAIN_PIN_KERNEL_BRANCH_UNREADABLE",
  "DOMAIN_PIN_KERNEL_REPOSITORY_MISSING",
  "DOMAIN_PIN_KERNEL_COMMIT_ABBREVIATED",
  "DOMAIN_PIN_KERNEL_COMMIT_MISSING",
  "DOMAIN_PIN_KERNEL_OBJECT_FORMAT_UNSUPPORTED",
  "DOMAIN_PIN_KERNEL_DECLARATION_MISSING",
  "DOMAIN_PIN_KERNEL_DECLARATION_INVALID",
  "DOMAIN_PIN_KERNEL_ENTRY_UNSUPPORTED",
] as const;
