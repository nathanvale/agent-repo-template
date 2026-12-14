export function bunPin(version: string): {
  readonly devEngines: {
    readonly packageManager: {
      readonly name: "bun";
      readonly version: string;
      readonly onFail: "error";
    };
  };
} {
  return {
    devEngines: { packageManager: { name: "bun", version, onFail: "error" } },
  };
}

export function bunSupportFloor(version: string): {
  readonly devEngines: {
    readonly packageManager: {
      readonly name: "bun";
      readonly version: string;
      readonly onFail: "error";
    };
  };
} {
  if (version.startsWith(">=")) return bunPin(version);
  const major = Number(version.split(".")[0]);
  return bunPin(
    Number.isSafeInteger(major)
      ? `>=${version} <${String(major + 1)}.0.0`
      : `>=${version}`,
  );
}
