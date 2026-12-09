import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import { homeOption, lintTimingOption } from "../shared/command-words.ts";
import { doctor, formatDoctorReport } from "./doctor.ts";

const doctorIdentity = "bun-typescript-template.doctor" as const;

const noInput = {
  arguments: [],
  options: [],
  constraints: [],
  deadlineSupported: false,
  additionalArguments: false,
  additionalOptions: false,
} as const;

const noEffects = {
  completed: [],
  remaining: [],
  uncertain: [],
  inventoryComplete: true,
} as const;

export function doctorCommand(root: string) {
  return command({
    identity: doctorIdentity,
    route: ["doctor"],
    summary:
      "Check that this checkout can run the check command and gates, and name a repair for each failure.",
    input: { ...noInput, options: [homeOption, lintTimingOption] },
    capabilities: { diagnostics: true },
    stations: [
      station(cliCauses, {
        commandIdentity: doctorIdentity,
        causeCode: "SUCCESS_UNCHANGED",
        trigger: "Every readiness check passed.",
        repairAction: null,
        guidance: { next: { kind: "done" } },
        retryDelayPolicy: { kind: "none" },
        reachability: "required",
        unreachableRationale: null,
        independentObservable: `${doctorIdentity}:ready`,
      }),
      station(cliCauses, {
        commandIdentity: doctorIdentity,
        causeCode: "DOMAIN_DOCTOR_CHECK_FAILED",
        trigger: "At least one readiness check failed.",
        repairAction:
          "Apply each failed check's repair, then run bun run doctor again.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Apply each failed check's repair, then run bun run doctor again.",
          },
        },
        retryDelayPolicy: { kind: "none" },
        reachability: "required",
        unreachableRationale: null,
        independentObservable: `${doctorIdentity}:check-failed`,
      }),
    ],
    run: async (input, context) => {
      const report = await doctor(
        root,
        undefined,
        {
          home: input["--home"],
          environment: process.env,
        },
        { slowLint: input["--slow-lint"] },
      );
      const results = report.results.map((result) => ({ ...result }));
      if (report.ready) {
        context.diagnostics.record(
          "doctor.ready",
          { ready: true, resultCount: results.length },
          "info",
        );
        return context.result(
          { commandIdentity: doctorIdentity, causeCode: "SUCCESS_UNCHANGED" },
          {
            message: `${formatDoctorReport(report)}Checkout is ready.`,
            data: { ready: true, results },
            effects: noEffects,
          },
        );
      }
      const failing = results.filter((result) => result.status === "FAIL");
      context.diagnostics.record(
        "doctor.check-failed",
        {
          ready: false,
          failedChecks: failing.map((result) => result.check),
        },
        "warning",
      );
      return context.result(
        {
          commandIdentity: doctorIdentity,
          causeCode: "DOMAIN_DOCTOR_CHECK_FAILED",
        },
        {
          message: formatDoctorReport(report).trimEnd(),
          data: { ready: false, results },
          effects: noEffects,
        },
      );
    },
  });
}
