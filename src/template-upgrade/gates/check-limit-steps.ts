import type { TemplateUpgradeStepCommand } from "../report.ts";
import { RECORDED_HITS_STEP } from "../recorded-hits/recorded-hits.ts";

export const FALLOW_AUDIT_STEP = "fallow audit";

const CHECK_LIMIT_STEPS: ReadonlySet<TemplateUpgradeStepCommand> = new Set([
  "bun run check",
  RECORDED_HITS_STEP,
  FALLOW_AUDIT_STEP,
]);

export function checkTimedOutField(
  failedStep: TemplateUpgradeStepCommand,
  timedOut: boolean,
): { readonly checkTimedOut?: true } {
  return timedOut && CHECK_LIMIT_STEPS.has(failedStep)
    ? { checkTimedOut: true }
    : {};
}
