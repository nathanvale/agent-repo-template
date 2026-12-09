import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import {
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import type { PathBoundary } from "../shared/programs.ts";
import { resolveCheckoutRoot } from "../shared/programs.ts";
import { envRepair, executeTasksRun, installRepair } from "./tasks.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.tasks.run";

const taskValue = {
  kind: "string",
  minLength: 1,
  maxLength: 64,
  choices: null,
  pattern: "^[a-z][a-z0-9:-]*$",
} as const;

function taskArgument<Name extends string>(name: Name, required: boolean) {
  return {
    name,
    summary: required
      ? "A Turborepo task to run, such as build or test."
      : "Another Turborepo task to run in the same run.",
    required,
    value: taskValue,
  } as const;
}

function flag<Name extends string>(name: Name, summary: string) {
  return {
    name,
    aliases: [],
    summary,
    required: false,
    repeatable: false,
    value: null,
  } as const;
}

function turboArgs(input: {
  readonly task?: string | undefined;
  readonly "second-task"?: string | undefined;
  readonly "third-task"?: string | undefined;
  readonly "--filter"?: readonly string[] | undefined;
  readonly "--affected"?: boolean | undefined;
  readonly "--force"?: boolean | undefined;
}): string[] {
  const tasks = [input.task, input["second-task"], input["third-task"]].flatMap(
    (task) => (task === undefined ? [] : [task]),
  );
  return [
    ...tasks,
    ...(input["--filter"] ?? []).map((filter) => `--filter=${filter}`),
    ...(input["--affected"] === true ? ["--affected"] : []),
    ...(input["--force"] === true ? ["--force"] : []),
  ];
}

export function tasksRunCommand(parsePath: PathBoundary) {
  return command({
    identity,
    route: ["tasks", "run"],
    summary:
      "Run Turborepo tasks quietly with the cache shared across worktrees, naming each failed task and its log file.",
    input: {
      arguments: [
        taskArgument("task", true),
        taskArgument("second-task", false),
        taskArgument("third-task", false),
      ],
      options: [
        {
          name: "--filter",
          aliases: [],
          summary:
            "A Turborepo --filter value, such as the package name in package.json.",
          required: false,
          repeatable: true,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 256,
            choices: null,
            pattern: null,
          },
        },
        flag("--affected", "Run only the tasks a change since main affects."),
        flag("--force", "Ignore the cache and run every task."),
        rootOption,
      ],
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
        trigger: "turbo run exited 0.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable: "turbo run exited 0 for the named tasks.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_TASKS_FAILED",
        trigger: "turbo run exited non-zero or timed out.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Read each failed task's log file the message names (or the turbo output it holds when it names no log file), fix the failure, then run the same tasks again.",
          },
        },
        repairAction:
          "Repair: read each failed task's log file the message names (or the turbo output it holds when it names no log file), fix the failure, then run the same tasks again.",
        independentObservable:
          "turbo run exited non-zero; its run summary names each failed task.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_PROGRAM_MISSING",
        trigger: "The repository's turbo binary or the env program is missing.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Install the repository's dependencies (turbo), or the system env program, then run the same tasks again.",
          },
        },
        repairAction: `Repair: for a missing turbo binary, ${installRepair} For a missing env program, ${envRepair}`,
        independentObservable:
          "<root>/node_modules/.bin/turbo does not exist, or Bun.which('env') returns null.",
      }),
    ],
    run: async (input, context) => {
      const root = resolveCheckoutRoot(input["--root"]);
      const args = turboArgs(input);
      const outcome = await executeTasksRun(
        context.programs,
        parsePath,
        root,
        args,
      );
      if (outcome.kind === "missing")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_PROGRAM_MISSING" },
          { message: outcome.message, data: null, effects: noChange },
        );
      if (outcome.kind === "failed")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_TASKS_FAILED" },
          { message: outcome.message, data: outcome.data, effects: noChange },
        );
      return context.result(
        { commandIdentity: identity, causeCode: succeeded },
        { message: outcome.message, data: outcome.data, effects: noChange },
      );
    },
  });
}
