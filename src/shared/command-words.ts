export const readOnlyDefaults = {
  retryDelayPolicy: { kind: "none" },
  reachability: "required",
  unreachableRationale: null,
} as const;

export const noChange = {
  completed: [],
  remaining: [],
  uncertain: [],
  inventoryComplete: true,
} as const;

export const rootOption = {
  name: "--root",
  aliases: [],
  summary:
    "Repository root to check (defaults to the repository that holds this CLI).",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 4096,
    choices: null,
    pattern: null,
  },
} as const;

export const homeOption = {
  name: "--home",
  aliases: [],
  summary:
    "Home directory whose agent installs and Turborepo settings the doctor step reads (defaults to the current user's home directory).",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 4096,
    choices: null,
    pattern: null,
  },
} as const;

export const lintTimingOption = {
  name: "--slow-lint",
  aliases: [],
  summary: "Print the slow-lint timing route for ESLint.",
  required: false,
  repeatable: false,
  value: null,
} as const;

export const baseOption = {
  name: "--base",
  aliases: [],
  summary: "Git ref the branch is compared with (default origin/main).",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 256,
    choices: null,
    pattern: null,
  },
} as const;
