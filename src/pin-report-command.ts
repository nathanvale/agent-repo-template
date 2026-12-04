import { resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "./causes.ts";
import { CliError } from "./cli-error.ts";
import { noChange, readOnlyDefaults, rootOption } from "./command-words.ts";
import { readKernelPin, siblingKernelPath } from "./kernel-pin.ts";
import { pinMoveReport, pinMoveReportText } from "./pin-move-report.ts";
import { kernelOption } from "./pin-refusals.ts";
import { checkoutRoot } from "./programs.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.pin.report";
const reportRepair =
  "give a kernel repository that holds both commits, then run pin report again.";

function formatReportError(error: unknown): string {
  if (error instanceof CliError)
    return `${error.message}. Repair: ${error.repair}`;
  const raw = error instanceof Error ? error.message : String(error);
  return raw.includes("Repair:") ? raw : `${raw} Repair: ${reportRepair}`;
}

const revisionValue = {
  kind: "string",
  minLength: 1,
  maxLength: 256,
  choices: null,
  pattern: null,
} as const;

export function pinReportCommand() {
  return command({
    identity,
    route: ["pin", "report"],
    summary:
      "Report the kernel files added, changed and removed, kernel changesets, and commit log between two kernel commits.",
    input: {
      arguments: [
        {
          name: "from",
          summary: "Starting kernel commit or revision.",
          required: true,
          value: revisionValue,
        },
        {
          name: "to",
          summary: "Target kernel commit or revision.",
          required: true,
          value: revisionValue,
        },
      ],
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
          "Both commits exist in the kernel repository and the report was built.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "git ls-tree and git log succeeded for both commits.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_PIN_REPORT_FAILED",
        trigger:
          "The kernel repository could not be found or does not hold both commits.",
        guidance: { next: { kind: "instruction", text: reportRepair } },
        repairAction: `Repair: ${reportRepair}`,
        independentObservable:
          "Reading kernel-pin.json or running git ls-tree / git log failed.",
      }),
    ],
    run: (input, context) => {
      try {
        const root = resolve(input["--root"] ?? checkoutRoot);
        const repository =
          input["--kernel"] ?? siblingKernelPath(root, readKernelPin(root));
        const report = pinMoveReport(repository, input.from, input.to);
        return context.result(
          { commandIdentity: identity, causeCode: succeeded },
          {
            message: pinMoveReportText(report).trimEnd(),
            data: {
              from: report.from,
              to: report.to,
              ...(report.changesets === undefined
                ? {}
                : {
                    changesets: report.changesets.map((entry) => ({
                      ...entry,
                    })),
                  }),
              added: [...report.added],
              changed: [...report.changed],
              removed: [...report.removed],
              log: [...report.log],
            },
            effects: noChange,
          },
        );
      } catch (error) {
        const message = formatReportError(error);
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_PIN_REPORT_FAILED" },
          { message, data: null, effects: noChange },
        );
      }
    },
  });
}
