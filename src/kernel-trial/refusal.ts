import { KernelRefusal } from "../kernel/kernel.ts";
import { pinCauseCode } from "../shared/causes.ts";
import { CliError } from "../shared/cli-error.ts";
import { KernelPinRefusal } from "../shared/kernel-pin.ts";
import { verifyRefusalCauses } from "../shared/pin-command-words.ts";
import { pinRefusalDefinitions } from "../shared/pin-refusal-rows.ts";

const trialRefusalCauses = [
  ...verifyRefusalCauses,
  "DOMAIN_PIN_TRIAL_FAILED",
  "DOMAIN_PIN_TRIAL_STOPPED",
] as const;

export type TrialRefusalCause = (typeof trialRefusalCauses)[number];

function rawCodeAndMessage(
  error: unknown,
  isTrialRefusal: (
    value: unknown,
  ) => value is { code: string; message: string },
): { readonly code: string; readonly message: string } | undefined {
  if (
    isTrialRefusal(error) ||
    error instanceof KernelPinRefusal ||
    error instanceof KernelRefusal
  )
    return { code: error.code, message: error.message };
  if (error instanceof CliError)
    return {
      code: error.code,
      message: `${error.message} Repair: ${error.repair}`,
    };
  return undefined;
}

function matchedCause(code: string): TrialRefusalCause | undefined {
  const mapped = pinCauseCode(code);
  if (mapped === undefined || !Object.hasOwn(pinRefusalDefinitions, mapped))
    return undefined;
  return trialRefusalCauses.find((candidate) => candidate === mapped);
}

export function classifyTrialError(
  error: unknown,
  isTrialRefusal: (
    value: unknown,
  ) => value is { code: string; message: string },
):
  | { readonly causeCode: TrialRefusalCause; readonly message: string }
  | undefined {
  const raw = rawCodeAndMessage(error, isTrialRefusal);
  const causeCode = raw === undefined ? undefined : matchedCause(raw.code);
  if (causeCode !== undefined && raw !== undefined)
    return { causeCode, message: raw.message };
  if (error instanceof CliError)
    return {
      causeCode: "DOMAIN_PIN_TRIAL_FAILED",
      message: `${error.message}. Repair: ${error.repair}`,
    };
  if (error instanceof Error && error.message.includes("Repair:"))
    return { causeCode: "DOMAIN_PIN_TRIAL_FAILED", message: error.message };
  return undefined;
}
