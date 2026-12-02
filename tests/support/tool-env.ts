const groupsLogsAndDropsHashLines = new Set(["GITHUB_ACTIONS"]);

export function toolEnv(
  extra: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {
    TURBO_TELEMETRY_DISABLED: "1",
    TURBO_NO_UPDATE_NOTIFIER: "1",
  };
  for (const [name, value] of Object.entries(process.env))
    if (
      value !== undefined &&
      !name.startsWith("TURBO_") &&
      !groupsLogsAndDropsHashLines.has(name)
    )
      env[name] = value;
  return { ...env, ...extra };
}
