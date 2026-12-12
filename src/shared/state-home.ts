import { existsSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { station } from "agent-cli-kernel";
import type { Refusal, stateAddon } from "agent-cli-kernel/addons/state";
import { xdgBaseFolder } from "agent-cli-kernel/xdg-base";
import { cliCauses } from "./causes.ts";
import { readOnlyDefaults } from "./command-words.ts";
import { userFolderSuite } from "../pin/pin.ts";

export const stateHomeVariable = "TEMPLATE_STATE_HOME";

export function frontDoorStateRoot(
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const configured = environment[stateHomeVariable];
  if (configured !== undefined && configured !== "")
    return isAbsolute(configured) ? resolve(configured) : undefined;
  const base = xdgBaseFolder(environment, "state");
  if (base === undefined) return undefined;
  return join(base, userFolderSuite(), "bun-typescript-template", "state");
}

export function templateCacheFolder(
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const base = xdgBaseFolder(environment, "cache");
  if (base === undefined) return undefined;
  return join(base, userFolderSuite(), "bun-typescript-template");
}

export type FrontDoorState = ReturnType<typeof stateAddon>;

export const pendingIdentity = "bun-typescript-template.pending";

export const pendingStep = {
  kind: "command",
  command: pendingIdentity,
  args: [],
} as const;

const missingStateHomeRepair = `set ${stateHomeVariable} to an absolute folder (or unset ${stateHomeVariable} and set XDG_STATE_HOME or HOME to an absolute folder), then run the command again.`;

export const missingStateHomeMessage = `No state folder: either ${stateHomeVariable} is set to a relative path (which takes precedence over XDG_STATE_HOME and HOME), or ${stateHomeVariable}, XDG_STATE_HOME and HOME give no absolute folder. Repair: ${missingStateHomeRepair}`;

export function missingStateHomeRow<const Identity extends string>(
  commandIdentity: Identity,
) {
  return station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity,
    causeCode: "DOMAIN_STATE_HOME_UNSET",
    trigger: `${stateHomeVariable} is set to a relative path, or ${stateHomeVariable}, XDG_STATE_HOME and HOME give no absolute state folder.`,
    guidance: {
      next: {
        kind: "instruction",
        text: `Set ${stateHomeVariable} to an absolute folder (or unset ${stateHomeVariable} and set XDG_STATE_HOME or HOME to an absolute folder), then run the command again.`,
      },
    },
    repairAction: `Repair: ${missingStateHomeRepair}`,
    independentObservable: `${commandIdentity}:state-home-unset`,
  });
}

export function refusalCauseText(outcome: Refusal): string {
  if (outcome.kind !== "unavailable") return outcome.kind;
  return outcome.detail === undefined
    ? `${outcome.kind} (${outcome.reason})`
    : `${outcome.kind} (${outcome.reason}: ${outcome.detail})`;
}

export function stateRefusalRepair(
  outcome: Refusal,
  repairs: {
    readonly held: string;
    readonly unresolved: string;
    readonly corrupt: string;
    readonly unavailable: string;
  },
): string {
  if (outcome.kind === "held-lock") return repairs.held;
  if (outcome.kind === "unresolved-case") return repairs.unresolved;
  if (outcome.kind === "unavailable" && outcome.reason === "store-corrupt")
    return repairs.corrupt;
  return repairs.unavailable;
}

export function resolvedPathOf(path: string): string {
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync(absolute);
  const parent = dirname(absolute);
  return parent === absolute
    ? absolute
    : join(resolvedPathOf(parent), basename(absolute));
}
