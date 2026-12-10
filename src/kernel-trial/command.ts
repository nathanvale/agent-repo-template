import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import { CliError } from "../shared/cli-error.ts";
import {
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import { readKernelPin, siblingKernelPath } from "../pin/pin.ts";
import { type TrialActive, withStopSignals } from "../shared/stop-signals.ts";
import { kernelTrial } from "./kernel-trial.ts";
import {
  pinRefusalDefinitions,
  verifyRefusalRows,
} from "../shared/pin-refusal-rows.ts";
import {
  classifyRefusal,
  commitArgument,
  kernelOption,
  verifyRefusalCauses,
} from "../pin/refusals.ts";
import { checkoutRoot } from "../shared/programs.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.kernel-trial" as const;

const trialRefusalCauses = [
  ...verifyRefusalCauses,
  "DOMAIN_PIN_TRIAL_FAILED",
  "DOMAIN_PIN_TRIAL_STOPPED",
] as const;

function classifyTrialError(error: unknown) {
  const refused = classifyRefusal(error, trialRefusalCauses);
  if (refused !== undefined) return refused;
  if (error instanceof CliError)
    return {
      causeCode: "DOMAIN_PIN_TRIAL_FAILED" as const,
      message: `${error.message}. Repair: ${error.repair}`,
    };
  if (error instanceof Error && error.message.includes("Repair:"))
    return {
      causeCode: "DOMAIN_PIN_TRIAL_FAILED" as const,
      message: error.message,
    };
  return undefined;
}

export function kernelTrialCommand() {
  return command({
    identity,
    route: ["kernel-trial"],
    summary:
      "Run the kernel trial for a candidate kernel commit: bootstrap a generated repository with that commit, install, and run its check command.",
    input: {
      arguments: [commitArgument],
      options: [kernelOption, rootOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: succeeded,
        trigger:
          "The generated repository installed the kernel commit and passed its check command.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "bun run check exited 0 in the trial repository.",
      }),
      ...verifyRefusalRows(identity),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_PIN_TRIAL_FAILED",
        trigger: pinRefusalDefinitions.DOMAIN_PIN_TRIAL_FAILED.trigger,
        repairAction: pinRefusalDefinitions.DOMAIN_PIN_TRIAL_FAILED.repair,
        guidance: {
          next: {
            kind: "instruction",
            text: pinRefusalDefinitions.DOMAIN_PIN_TRIAL_FAILED.repair,
          },
        },
        independentObservable: `${identity}:domain_pin_trial_failed`,
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_PIN_TRIAL_STOPPED",
        trigger: pinRefusalDefinitions.DOMAIN_PIN_TRIAL_STOPPED.trigger,
        repairAction: pinRefusalDefinitions.DOMAIN_PIN_TRIAL_STOPPED.repair,
        guidance: {
          next: {
            kind: "instruction",
            text: pinRefusalDefinitions.DOMAIN_PIN_TRIAL_STOPPED.repair,
          },
        },
        independentObservable: `${identity}:domain_pin_trial_stopped`,
      }),
    ],
    run: async (input, context) => {
      const root = resolve(input["--root"] ?? checkoutRoot);
      const folder = mkdtempSync(join(tmpdir(), "kernel-trial-"));
      const active: TrialActive = {};
      const onAbort = () => {
        active.stoppedBy ??= "SIGTERM";
        active.stop?.();
      };
      context.signal.addEventListener("abort", onAbort, { once: true });
      try {
        const repository =
          input["--kernel"] ?? siblingKernelPath(root, readKernelPin(root));
        const kernel = { repository, commit: input.commit };
        await withStopSignals(active, () =>
          kernelTrial({ kernel, folder, active }),
        );
        return context.result(
          { commandIdentity: identity, causeCode: succeeded },
          {
            message: `Kernel trial passed: ${kernel.commit}.`,
            data: { commit: kernel.commit, repository: kernel.repository },
            effects: noChange,
          },
        );
      } catch (error) {
        const refused = classifyTrialError(error);
        if (refused === undefined) throw error;
        return context.result(
          { commandIdentity: identity, causeCode: refused.causeCode },
          { message: refused.message, data: null, effects: noChange },
        );
      } finally {
        context.signal.removeEventListener("abort", onAbort);
        rmSync(folder, { recursive: true, force: true });
      }
    },
  });
}
