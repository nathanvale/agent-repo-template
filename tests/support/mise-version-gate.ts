import {
  type MiseAdapter,
  type MiseVersion,
  type MiseVersionResult,
  parseMiseVersionOutput,
  type ProcessEnvironment,
} from "../../scripts/mise-adapter.ts";

export type MiseVersionGateOptions = {
  readonly mise: Pick<MiseAdapter, "version">;
  readonly cwd: string;
  readonly env: ProcessEnvironment;
  readonly ciEnv?: ProcessEnvironment | undefined;
  readonly recordedVersionOutput: string;
};

export type MiseVersionGateVerdict =
  | { readonly kind: "run"; readonly version: MiseVersion }
  | {
      readonly kind: "fail";
      readonly installed: string;
      readonly recorded: MiseVersion;
      readonly message: string;
    }
  | {
      readonly kind: "skip";
      readonly installed: string;
      readonly recorded: MiseVersion;
      readonly reason: string;
    };

export type MiseVersionGateOutcome =
  | { readonly kind: "ran"; readonly version: MiseVersion }
  | { readonly kind: "skipped"; readonly reason: string };

export type RunWithMiseVersionGateOptions = MiseVersionGateOptions & {
  readonly reportSkip?: ((reason: string) => void) | undefined;
};

function isCiEnvironment(env: ProcessEnvironment): boolean {
  const value = env.CI?.trim().toLowerCase();
  return (
    value !== undefined && value !== "" && value !== "0" && value !== "false"
  );
}

function describeProbeFailure(
  probe: Exclude<MiseVersionResult, { readonly kind: "ok" }>,
): string {
  switch (probe.kind) {
    case "missing":
      return "mise is not installed on PATH";
    case "invalid-version":
      return `unparseable mise --version "${probe.firstLine}"`;
    case "timed-out":
      return `${probe.command} timed out after ${String(probe.limitMilliseconds)} ms`;
    case "exited":
      return `mise --version exited ${String(probe.exitCode)} (${probe.stderrFirstLine})`;
    default: {
      const unhandled: never = probe;
      return unhandled;
    }
  }
}

function mismatchVerdict(
  env: ProcessEnvironment,
  installed: string,
  recorded: MiseVersion,
  message: string,
): MiseVersionGateVerdict {
  return isCiEnvironment(env)
    ? { kind: "fail", installed, recorded, message }
    : { kind: "skip", installed, recorded, reason: message };
}

export function evaluateMiseVersionGate(
  options: MiseVersionGateOptions,
): MiseVersionGateVerdict {
  const parsed = parseMiseVersionOutput(options.recordedVersionOutput);
  if (!parsed.ok)
    throw new Error(
      `Recorded mise version "${options.recordedVersionOutput}" could not be parsed. Repair: re-record with bun run record:mise-contract.`,
    );
  const recorded = parsed.version;
  const gateEnv = options.ciEnv ?? options.env;
  const probe = options.mise.version({ cwd: options.cwd, env: options.env });
  if (probe.kind === "ok") {
    if (probe.version === recorded)
      return { kind: "run", version: probe.version };
    const message = `installed mise ${probe.version} does not match recorded contract version ${recorded}. Repair: re-record with bun run record:mise-contract on the pinned mise version, or move the workflow pin to ${recorded}.`;
    return mismatchVerdict(gateEnv, probe.version, recorded, message);
  }
  const installed = describeProbeFailure(probe);
  const message = `real mise probe failed (${installed}) against recorded contract version ${recorded}. Repair: install mise ${recorded} and re-record with bun run record:mise-contract, or move the workflow pin.`;
  return mismatchVerdict(gateEnv, installed, recorded, message);
}

function defaultReportSkip(reason: string): void {
  process.stderr.write(`[SKIP mise-version-gate] ${reason}\n`);
}

export async function runWithMiseVersionGate(
  options: RunWithMiseVersionGateOptions,
  run: (version: MiseVersion) => Promise<void> | void,
): Promise<MiseVersionGateOutcome> {
  const verdict = evaluateMiseVersionGate(options);
  switch (verdict.kind) {
    case "run":
      await run(verdict.version);
      return { kind: "ran", version: verdict.version };
    case "fail":
      throw new Error(verdict.message);
    case "skip": {
      (options.reportSkip ?? defaultReportSkip)(verdict.reason);
      return { kind: "skipped", reason: verdict.reason };
    }
    default: {
      const unhandled: never = verdict;
      return unhandled;
    }
  }
}
