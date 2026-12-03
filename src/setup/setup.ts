import { resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../causes.ts";
import {
  homeOption,
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../command-words.ts";
import type { PathBoundary } from "../programs.ts";
import { checkoutRoot } from "../programs.ts";
import { doctor } from "../doctor.ts";
import { boundedMessage, failureWords } from "../turbo/rules.ts";
import { runTurboTasks } from "../turbo/turbo.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.setup";
const tasksRepair =
  "read each failed task's log file above, fix the failure (run bun install --frozen-lockfile first in a fresh worktree), then run bun run setup again.";
const doctorRepair =
  "apply the repair the message names, then run bun run setup again.";

export type Environment = Readonly<Record<string, string | undefined>>;

export function setupCommand(
  parsePath: PathBoundary,
  environment: Environment,
) {
  return command({
    identity,
    route: ["setup"],
    summary:
      "Get a fresh worktree ready: run the doctor, then turbo run build test through the shared cache, and print Ready. or the first failing step with its repair.",
    input: {
      arguments: [],
      options: [homeOption, rootOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: { programs: true },
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: succeeded,
        trigger:
          "The doctor found no failed check and turbo run build test exited 0.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable: "Both steps passed.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_SETUP_DOCTOR_STEP_FAILED",
        trigger: "The doctor step reported a failed check.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Apply the repair the message names, then run setup again.",
          },
        },
        repairAction: `Repair: ${doctorRepair}`,
        independentObservable: "bun run doctor reports a failed check.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_SETUP_TASKS_STEP_FAILED",
        trigger: "turbo run build test failed or could not start.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Fix each failed task the message names, then run setup again.",
          },
        },
        repairAction: `Repair: ${tasksRepair}`,
        independentObservable: "turbo run build test exited non-zero.",
      }),
    ],
    run: async (input, context) => {
      const root = resolve(input["--root"] ?? checkoutRoot);
      const report = await doctor(root, undefined, {
        home: input["--home"],
        environment,
      });
      const failed = report.results.find((result) => result.status === "FAIL");
      if (failed !== undefined)
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_SETUP_DOCTOR_STEP_FAILED",
          },
          {
            message: `Setup stopped at the doctor step: ${failed.check}: ${failed.detail}`,
            data: null,
            effects: noChange,
          },
        );
      const ran = await runTurboTasks(context.programs, parsePath, root, [
        "build",
        "test",
      ]);
      if (ran.kind !== "passed")
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_SETUP_TASKS_STEP_FAILED",
          },
          {
            message: boundedMessage(
              `Setup stopped at the tasks step: ${ran.kind === "missing" ? `turbo cannot run (${ran.detail})` : `failed: ${failureWords(ran.failed, ran.note)}`}`,
              ran.kind === "missing" ? "" : ran.output,
              tasksRepair,
            ),
            data: null,
            effects: noChange,
          },
        );
      const warnings = report.results
        .filter((result) => result.status === "WARN")
        .map((result) => ` Warning [${result.check}]: ${result.detail}`);
      return context.result(
        { commandIdentity: identity, causeCode: succeeded },
        {
          message: `Ready.${warnings.join("")}`,
          data: { root, warnings: warnings.length },
          effects: noChange,
        },
      );
    },
  });
}
