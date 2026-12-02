const requiredFlags = [
  "errorsOnlyShowHash",
  "filterUsingTasks",
  "strictTaskEntrypointSelection",
] as const;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function descriptionProblems(tasks: Record<string, unknown>): string[] {
  return Object.entries(tasks).flatMap(([name, task]) => {
    const description = record(task).description;
    return typeof description === "string" && description.trim() !== ""
      ? []
      : [
          `turbo.json task ${name} has no description. Repair: write what the task runs and what it caches, so an agent reads it with turbo's agent guidance.`,
        ];
  });
}

function callsTurbo(command: string): boolean {
  return /(?:^|[\s;&|(])(?:bunx\s+|node_modules\/\.bin\/)?turbo(?:\s|$)/.test(
    command,
  );
}

function recursionProblems(
  tasks: Record<string, unknown>,
  scripts: Record<string, unknown>,
): string[] {
  return Object.entries(scripts).flatMap(([name, command]) =>
    name in tasks && typeof command === "string" && callsTurbo(command)
      ? [
          `package.json script ${name} calls Turborepo, and Turborepo runs the script ${name} for the task ${name}. Repair: rename the script that calls Turborepo, so the task cannot start itself.`,
        ]
      : [],
  );
}

function settingProblems(config: Record<string, unknown>): string[] {
  const flags = record(config.futureFlags);
  return [
    ...requiredFlags.flatMap((flag) =>
      flags[flag] === true
        ? []
        : [
            `turbo.json futureFlags does not set ${flag} to true. Repair: set it, as the skills repository's turbo.json does.`,
          ],
    ),
    ...(config.noUpdateNotifier === true
      ? []
      : [
          "turbo.json does not set noUpdateNotifier to true. Repair: set it, so Turborepo's update notice never reaches an agent.",
        ]),
  ];
}

export function turboConfigProblems(
  config: unknown,
  scripts: unknown,
): string[] {
  const parsed = record(config);
  const tasks = record(parsed.tasks);
  return [
    ...descriptionProblems(tasks),
    ...recursionProblems(tasks, record(scripts)),
    ...settingProblems(parsed),
  ];
}
