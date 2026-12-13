const SAFE_COMMAND_PATH_PATTERN = /^[A-Za-z0-9_@%+=:,./-]+$/;

export function formatCommandPath(value: string): string {
  if (value !== "" && SAFE_COMMAND_PATH_PATTERN.test(value)) {
    return value;
  }
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function formatTemplateUpgradeCommand(
  action: "apply" | "recover",
  repository: string,
  target7: string,
): string {
  return `bun run upgrade ${action} --repository ${formatCommandPath(repository)} --to ${target7}`;
}
