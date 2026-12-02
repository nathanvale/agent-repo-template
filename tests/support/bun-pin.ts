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
