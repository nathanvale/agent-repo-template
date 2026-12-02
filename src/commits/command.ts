import { resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { readRepository } from "../../scripts/repository.ts";
import { cliCauses } from "../causes.ts";
import { noChange, readOnlyDefaults, rootOption } from "../command-words.ts";
import { checkoutRoot } from "../programs.ts";
import { withStopSignals } from "../pin-move.ts";
import { type Active, checkRange, type Run, type Verdict } from "./check.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.commits.check";
const messageLimit = 1_900;
const transcriptLimit = 65_536;
const refusalFor = {
  red: "DOMAIN_COMMITS_RED",
  "not-ready": "DOMAIN_COMMITS_NOT_READY",
  none: "DOMAIN_COMMITS_NONE",
  usage: "DOMAIN_COMMITS_NONE",
  "git-failed": "DOMAIN_COMMITS_GIT_FAILED",
  stopped: "DOMAIN_COMMITS_STOPPED",
} as const satisfies Record<
  Exclude<Verdict, "green"> | "git-failed" | "stopped",
  keyof typeof repairFor
>;

const revisionValue = {
  kind: "string",
  minLength: 1,
  maxLength: 256,
  choices: null,
  pattern: null,
} as const;

const baseArgument = {
  name: "base",
  summary: "Git revision the range starts after.",
  required: true,
  value: revisionValue,
} as const;

const headArgument = {
  name: "head",
  summary: "Git revision the range ends at (default HEAD).",
  required: false,
  value: revisionValue,
} as const;

function bounded(text: string, room: number): string {
  const flat = text.trimEnd();
  return flat.length > room ? `...${flat.slice(flat.length - room + 3)}` : flat;
}

const repairFor = {
  DOMAIN_COMMITS_RED:
    "change each red commit itself so the step the message names passes at that commit, then run commits check again.",
  DOMAIN_COMMITS_NOT_READY:
    "apply each repair the doctor names, then run commits check again.",
  DOMAIN_COMMITS_NONE:
    "name a base that head is ahead of, then run commits check again.",
  DOMAIN_COMMITS_GIT_FAILED:
    "fetch the base with full history and resolve any git lock, then run commits check again.",
  DOMAIN_COMMITS_STOPPED: "run commits check again and let it finish.",
} as const;

function refusalStation(
  causeCode: keyof typeof repairFor,
  trigger: string,
  observable: string,
) {
  const repair = repairFor[causeCode];
  return station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: identity,
    causeCode,
    trigger,
    guidance: { next: { kind: "instruction", text: repair } },
    repairAction: `Repair: ${repair}`,
    independentObservable: observable,
  });
}

export function commitsCheckCommand() {
  return command({
    identity,
    route: ["commits", "check"],
    summary:
      "Check out each commit in base..head in its own worktree, run install, typecheck and lint there, and name every red commit with its failing step and a rerun line.",
    input: {
      arguments: [baseArgument, headArgument],
      options: [rootOption],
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
          "Every commit in the range passed install, typecheck and lint.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "Each commit's worktree ran bun install, bun run typecheck and bun run lint and exited 0.",
      }),
      refusalStation(
        "DOMAIN_COMMITS_RED",
        "At least one commit in the range failed install, typecheck or lint.",
        "A commit's worktree ran a step that exited non-zero.",
      ),
      refusalStation(
        "DOMAIN_COMMITS_NOT_READY",
        "The doctor reported a failing readiness check, so no commit was checked.",
        "The doctor report holds a FAIL line.",
      ),
      refusalStation(
        "DOMAIN_COMMITS_NONE",
        "No commit lies in base..head, so the gate would check nothing.",
        "git rev-list base..head lists no commit.",
      ),
      refusalStation(
        "DOMAIN_COMMITS_GIT_FAILED",
        "git could not list the range or make a worktree.",
        "A git command the check runs exited non-zero.",
      ),
      refusalStation(
        "DOMAIN_COMMITS_STOPPED",
        "The run received SIGINT, SIGTERM or SIGHUP before every commit had a verdict.",
        "A stop signal reached the process.",
      ),
    ],
    run: async (input, context) => {
      const root = resolve(input["--root"] ?? checkoutRoot);
      const active: Active = {};
      const lines: string[] = [];
      const range = [
        input.base,
        ...(input.head === undefined ? [] : [input.head]),
      ];
      let verdict: Verdict | "git-failed" | "stopped";
      try {
        const run: Run = {
          root,
          fixedPoint:
            process.env.CHECK_COMMITS_SINCE ||
            readRepository(root).checkCommitsSince,
          active,
          write: (text) => lines.push(text),
        };
        verdict = (await withStopSignals(active, () => checkRange(range, run)))
          .verdict;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        lines.push(`${reason}\n`);
        verdict = active.stoppedBy === undefined ? "git-failed" : "stopped";
      }
      const transcript = lines.join("");
      const data = {
        base: input.base,
        transcript: transcript.slice(-transcriptLimit),
      };
      if (verdict === "green")
        return context.result(
          { commandIdentity: identity, causeCode: succeeded },
          {
            message: bounded(transcript, messageLimit),
            data,
            effects: noChange,
          },
        );
      const repair = `\nRepair: ${repairFor[refusalFor[verdict]]}`;
      return context.result(
        { commandIdentity: identity, causeCode: refusalFor[verdict] },
        {
          message: `${bounded(transcript, messageLimit - repair.length)}${repair}`,
          data,
          effects: noChange,
        },
      );
    },
  });
}
