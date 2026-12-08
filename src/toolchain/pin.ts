function field(value: unknown, key: string): unknown {
  return typeof value === "object" &&
    value !== null &&
    Object.hasOwn(value, key)
    ? Reflect.get(value, key)
    : undefined;
}

export function readBunPin(packageJson: unknown): string | undefined {
  const declared = field(field(packageJson, "devEngines"), "packageManager");
  const managers: readonly unknown[] = Array.isArray(declared)
    ? declared
    : [declared];
  const bun = managers.find((manager) => field(manager, "name") === "bun");
  const version = field(bun, "version");
  if (
    typeof version !== "string" ||
    version === "" ||
    field(bun, "onFail") !== "error"
  )
    return undefined;
  return /^[^+]+/.exec(version)?.[0];
}

if (import.meta.main) {
  const pin = readBunPin(await Bun.file(Bun.argv[2] ?? "package.json").json());
  if (pin === undefined) process.exitCode = 1;
  else process.stdout.write(`${pin}\n`);
}
