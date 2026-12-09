import type { FrontDoorState } from "../shared/state-home.ts";

export type PendingChangeRecord = {
  readonly operationId: string;
  readonly commandIdentity: string;
  readonly effects: readonly string[];
  readonly scope: readonly string[];
};

export type PendingReportOutcome =
  | { readonly ok: true; readonly unfinished: readonly PendingChangeRecord[] }
  | { readonly ok: false; readonly reason: string };

function scopeKeys(
  resources: readonly {
    readonly resource: string;
    readonly keys: readonly string[];
  }[],
): string[] {
  return resources.flatMap(({ resource, keys }) =>
    keys.map((key) => `${resource} ${key.replace(/^key:/, "")}`),
  );
}

export async function readPendingChanges(
  state: FrontDoorState,
): Promise<PendingReportOutcome> {
  const report = state.report();
  if (!report.ok && report.reason !== "missing")
    return { ok: false, reason: report.reason };
  const unfinished = report.ok
    ? await Promise.all(
        report.unfinished.map(async (entry) => {
          const record = await state.history(entry.operationId);
          return {
            operationId: entry.operationId,
            commandIdentity: entry.commandIdentity,
            effects: entry.effects,
            scope: record.ok ? scopeKeys(record.history.scope.resources) : [],
          };
        }),
      )
    : [];
  return { ok: true, unfinished };
}
