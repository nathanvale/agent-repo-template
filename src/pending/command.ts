import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../causes.ts";
import { noChange, readOnlyDefaults } from "../command-words.ts";
import {
  type FrontDoorState,
  pendingIdentity,
  missingStateHomeMessage,
  missingStateHomeRow,
} from "../state-home.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const unreadable =
  "DOMAIN_PRECONDITION_UNMET" satisfies keyof typeof commonCauses;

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

export function pendingCommand(
  state: FrontDoorState,
  home: string | undefined,
) {
  return command({
    identity: pendingIdentity,
    route: ["pending"],
    summary:
      "List the changes (pin move, repo-settings apply, stop-hook) that started and never finished.",
    input: {
      arguments: [],
      options: [],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: pendingIdentity,
        causeCode: succeeded,
        trigger: "The state folder was read, or does not exist yet.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Check each unfinished change by hand before running that command on the same scope again.",
          },
        },
        repairAction: null,
        independentObservable:
          "The state add-on report lists the unfinished operations.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: pendingIdentity,
        causeCode: unreadable,
        trigger: "The state folder exists and cannot be read.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Repair the state folder the message names, then run pending again.",
          },
        },
        repairAction:
          "Repair: check the permissions of the state folder the message names (TEMPLATE_STATE_HOME), then run pending again.",
        independentObservable: "The state add-on report is not ok.",
      }),
      missingStateHomeRow(pendingIdentity),
    ],
    run: async (_input, context) => {
      if (home === undefined)
        return context.result(
          {
            commandIdentity: pendingIdentity,
            causeCode: "DOMAIN_STATE_HOME_UNSET",
          },
          { message: missingStateHomeMessage, data: null, effects: noChange },
        );
      const report = state.report();
      if (!report.ok && report.reason !== "missing")
        return context.result(
          { commandIdentity: pendingIdentity, causeCode: unreadable },
          {
            message: `The state folder ${home} is ${report.reason}. Repair: check its permissions and contents, then run pending again.`,
            data: null,
            effects: noChange,
          },
        );
      const unfinished = report.ok
        ? await Promise.all(
            report.unfinished.map(async (entry) => {
              const record = await state.history(entry.operationId);
              return {
                operationId: entry.operationId,
                commandIdentity: entry.commandIdentity,
                effects: entry.effects,
                scope: record.ok
                  ? scopeKeys(record.history.scope.resources)
                  : [],
              };
            }),
          )
        : [];
      return context.result(
        { commandIdentity: pendingIdentity, causeCode: succeeded },
        {
          message: `${String(unfinished.length)} unfinished change${unfinished.length === 1 ? "" : "s"} in ${home}.`,
          data: { unfinished },
          effects: noChange,
        },
      );
    },
  });
}
