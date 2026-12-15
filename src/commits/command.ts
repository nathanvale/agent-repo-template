import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import {
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import {
  type CommitRangeVerdict,
  commitLabelsGitRepair,
  commitLabelRepairText,
  bodyOption,
  evaluateMessage,
  fittedCommitOutput,
  fromEnvOption,
  resolveCommitRoot,
  reportCommitLabels,
  runCommitRangeCheck,
  stagedCommitLabelReadRepair,
  subjectOption,
} from "./commits.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.commits.check";
const messageLimit = 1_900;
const transcriptLimit = 65_536;
const refusalFor = {
  red: "DOMAIN_COMMITS_RED",
  "message-red": "DOMAIN_COMMITS_MESSAGE_RED",
  "not-ready": "DOMAIN_COMMITS_NOT_READY",
  none: "DOMAIN_COMMITS_NONE",
  usage: "DOMAIN_COMMITS_NONE",
  "git-failed": "DOMAIN_COMMITS_GIT_FAILED",
  "revision-missing": "DOMAIN_COMMITS_REVISION_MISSING",
  stopped: "DOMAIN_COMMITS_STOPPED",
} as const satisfies Record<
  Exclude<CommitRangeVerdict, "green">,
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

const repairFor = {
  DOMAIN_COMMITS_RED:
    "change each red commit itself so the step the message names passes at that commit, then run commits check again.",
  DOMAIN_COMMITS_MESSAGE_RED:
    "replace the dash with a full stop, comma, colon or `to`, then run commits check again.",
  DOMAIN_COMMITS_NOT_READY:
    "apply each repair the doctor names, then run commits check again.",
  DOMAIN_COMMITS_NONE:
    "name a base that head is ahead of, then run commits check again.",
  DOMAIN_COMMITS_GIT_FAILED:
    "fetch the base with full history and resolve any git lock, then run commits check again.",
  DOMAIN_COMMITS_REVISION_MISSING:
    "correct the base or head revision the message names, or fetch it, then run commits check again.",
  DOMAIN_COMMITS_STOPPED: "run commits check again and let it finish.",
} as const;

function refusalStation(
  causeCode: keyof typeof repairFor,
  trigger: string,
  observable: string,
) {
  const repair: string = repairFor[causeCode];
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
      "Check out each commit in base..head in its own worktree, check its commit message, run install, typecheck and lint there, and name every red commit with its failing step and a rerun line. SIGINT and SIGTERM stop the run with exit 130 and 143 and print no result.",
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
          "Every commit in the range passed the commit message check, install, typecheck and lint.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "Each commit's message carried no em or en dash outside backticks, and its worktree ran bun install, bun run typecheck and bun run lint and exited 0.",
      }),
      refusalStation(
        "DOMAIN_COMMITS_RED",
        "At least one commit in the range failed install, typecheck or lint.",
        "A commit's worktree ran a step that exited non-zero.",
      ),
      refusalStation(
        "DOMAIN_COMMITS_MESSAGE_RED",
        "At least one commit in the range carried an em or en dash outside backticks in its commit message.",
        "A commit message contained an em or en dash outside backticks.",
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
        "git could not list the range, read a commit message, or make a worktree.",
        "A git command the check runs exited non-zero.",
      ),
      refusalStation(
        "DOMAIN_COMMITS_REVISION_MISSING",
        "The base or head revision does not resolve to a commit in the repository.",
        "git rev-list for the named revision exited non-zero.",
      ),
      refusalStation(
        "DOMAIN_COMMITS_STOPPED",
        "The run received SIGHUP before every commit had a verdict. SIGINT and SIGTERM end the process with exit 130 and 143 and no result.",
        "SIGHUP reached the process.",
      ),
    ],
    run: async (input, context) => {
      const root = resolveCommitRoot(input["--root"]);
      const range = [
        input.base,
        ...(input.head === undefined ? [] : [input.head]),
      ];
      const { verdict, parts } = await runCommitRangeCheck(root, range);
      const data = {
        base: input.base,
        transcript: fittedCommitOutput(parts, transcriptLimit),
      };
      if (verdict === "green")
        return context.result(
          { commandIdentity: identity, causeCode: succeeded },
          {
            message: fittedCommitOutput(parts, messageLimit),
            data,
            effects: noChange,
          },
        );
      const messageParts = parts.filter(
        (part) => !part.text.startsWith("Repair: "),
      );
      const repair = `\nRepair: ${repairFor[refusalFor[verdict]]}`;
      return context.result(
        { commandIdentity: identity, causeCode: refusalFor[verdict] },
        {
          message: `${fittedCommitOutput(messageParts, messageLimit - repair.length)}${repair}`,
          data,
          effects: noChange,
        },
      );
    },
  });
}

const messageIdentity = "bun-typescript-template.commits.message";
const missingMessageRepair =
  "pass --subject <title> or set PR_TITLE and pass --from-env, then run commits message again.";
const messageRedRepair =
  "fix each commit message rule violation named above, then run commits message again.";
const refusalFaultGitRepair =
  "set PR_BASE to the branch the pull request merges into, such as origin/main, fetch it with full history (git fetch origin main), and fix any planted fault record the message names, then run commits message again.";

function messageStation(
  causeCode:
    | "DOMAIN_COMMITS_MESSAGE_RED"
    | "DOMAIN_COMMITS_GIT_FAILED"
    | "DOMAIN_COMMITS_MESSAGE_MISSING",
  trigger: string,
  repair: string,
  independentObservable: string,
) {
  return station(cliCauses, {
    ...readOnlyDefaults,
    commandIdentity: messageIdentity,
    causeCode,
    trigger,
    guidance: { next: { kind: "instruction", text: repair } },
    repairAction: `Repair: ${repair}`,
    independentObservable,
  });
}

function messageFieldsOf(
  environment: Readonly<Record<string, string | undefined>>,
  flags: {
    readonly fromEnv: boolean;
    readonly subject: string | undefined;
    readonly body: string | undefined;
  },
) {
  if (!flags.fromEnv)
    return { subject: flags.subject, body: flags.body ?? "", base: undefined };
  return {
    subject: environment["PR_TITLE"],
    body: environment["PR_BODY"] ?? "",
    base: environment["PR_BASE"],
  };
}

export function commitsMessageCommand(
  environment: Readonly<Record<string, string | undefined>> = process.env,
) {
  return command({
    identity: messageIdentity,
    route: ["commits", "message"],
    summary:
      "Check a commit or pull request title and body against the commit message rules (conventional commit type and no em or en dashes outside backticks). With --from-env, also check the pull request body: a ticket line (Closes #N, Part of #N or No ticket: <reason>), no closing keyword before an issue reference inside a line, a Decisions in this change heading and filled no-fault lines; with PR_BASE set, also refuse a new refusal with no planted fault.",
    input: {
      arguments: [],
      options: [subjectOption, bodyOption, fromEnvOption, rootOption],
      constraints: [
        { kind: "exclusive", members: ["--from-env", "--subject"] },
        { kind: "exclusive", members: ["--from-env", "--body"] },
        { kind: "requires", ifPresent: "--root", thenPresent: "--from-env" },
      ],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: messageIdentity,
        causeCode: succeeded,
        trigger:
          "The subject and body passed every commit message rule, and with --from-env every pull request body rule.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "The subject starts with a conventional commit type and neither subject nor body contains an em or en dash outside backticks; with --from-env the body also holds a ticket line and a Decisions in this change heading, and no closing keyword sits before an issue reference inside a line.",
      }),
      messageStation(
        "DOMAIN_COMMITS_MESSAGE_RED",
        "The subject or body broke a commit message rule (conventional commit type or em/en dash outside backticks), or with --from-env a pull request body rule (ticket line, stray closing keyword, Decisions in this change heading, no-fault line, or with PR_BASE a new refusal with no planted fault).",
        messageRedRepair,
        "The subject lacked a conventional commit type, the subject or body contained an em or en dash outside backticks, or with --from-env the body lacked a ticket line or a Decisions in this change heading, put a closing keyword before an issue reference inside a line, held an unfilled no-fault line, or the branch added a Repair: line in a file no planted fault patches.",
      ),
      messageStation(
        "DOMAIN_COMMITS_GIT_FAILED",
        "With --from-env and PR_BASE set, git could not compare the branch with PR_BASE or read the planted faults at HEAD.",
        refusalFaultGitRepair,
        "git rev-parse, merge-base, diff, ls-tree or cat-file exited non-zero, or a planted fault record at HEAD did not parse.",
      ),
      messageStation(
        "DOMAIN_COMMITS_MESSAGE_MISSING",
        "No subject was supplied via --subject or via PR_TITLE with --from-env.",
        missingMessageRepair,
        "Neither --subject nor PR_TITLE with --from-env was provided.",
      ),
    ],
    run: async (input, context) => {
      const fromEnv = input["--from-env"] === true;
      const { subject, body, base } = messageFieldsOf(environment, {
        fromEnv,
        subject: input["--subject"],
        body: input["--body"],
      });
      if (subject === undefined) {
        return context.result(
          {
            commandIdentity: messageIdentity,
            causeCode: "DOMAIN_COMMITS_MESSAGE_MISSING",
          },
          {
            message: `${fromEnv ? "PR_TITLE is unset." : "No commit subject was provided."}\nRepair: ${missingMessageRepair}`,
            data: null,
            effects: noChange,
          },
        );
      }
      const verdict = await evaluateMessage({
        fromEnv,
        subject,
        body,
        root: resolveCommitRoot(input["--root"]),
        base,
      });
      if (verdict.kind === "git-failed")
        return context.result(
          {
            commandIdentity: messageIdentity,
            causeCode: "DOMAIN_COMMITS_GIT_FAILED",
          },
          {
            message: `${verdict.reason}\nRepair: ${refusalFaultGitRepair}`,
            data: { subject, failures: [] },
            effects: noChange,
          },
        );
      const { failures } = verdict;
      if (failures.length === 0) {
        return context.result(
          { commandIdentity: messageIdentity, causeCode: succeeded },
          {
            message: "Commit message passed all rules.",
            data: { subject, failures: [] },
            effects: noChange,
          },
        );
      }
      const detail = failures.map((failure) => failure.detail).join(" ");
      const repair = failures.map((failure) => failure.repair).join("; ");
      return context.result(
        {
          commandIdentity: messageIdentity,
          causeCode: "DOMAIN_COMMITS_MESSAGE_RED",
        },
        {
          message: `${detail}\nRepair: ${repair}.`,
          data: {
            subject,
            failures: failures.map(({ rule, detail: text, repair: fix }) => ({
              rule,
              detail: text,
              repair: fix,
            })),
          },
          effects: noChange,
        },
      );
    },
  });
}

const labelsIdentity = "bun-typescript-template.commits.labels";
const labelsBaseOption = {
  name: "--base",
  aliases: [],
  summary:
    "Git revision the range starts after (default origin/main); commits reachable from it are not judged.",
  required: false,
  repeatable: false,
  value: revisionValue,
} as const;
const labelsHeadOption = {
  name: "--head",
  aliases: [],
  summary: "Git revision the range ends at (default HEAD).",
  required: false,
  repeatable: false,
  value: revisionValue,
} as const;

const labelsMessageFileOption = {
  ...rootOption,
  name: "--message-file",
  summary:
    "Judge the commit being made instead of a range: its subject is the first line of this file that is neither blank nor a # comment, and its paths are the staged ones (the commit-msg hook passes the file Git hands it).",
} as const;

export function commitsLabelsCommand(
  environment: Readonly<Record<string, string | undefined>> = process.env,
) {
  const repair = commitLabelRepairText();
  return command({
    identity: labelsIdentity,
    route: ["commits", "labels"],
    summary:
      "Refuse any commit in base..head whose conventional commit type (test) promises test paths only but which changes a non-test path, naming the commit and each offending path.",
    input: {
      arguments: [],
      options: [
        labelsBaseOption,
        labelsHeadOption,
        labelsMessageFileOption,
        rootOption,
      ],
      constraints: [
        { kind: "exclusive", members: ["--message-file", "--base"] },
        { kind: "exclusive", members: ["--message-file", "--head"] },
      ],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: labelsIdentity,
        causeCode: succeeded,
        trigger:
          "Every test-labelled commit in the range changes test paths only.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "git diff-tree lists only test paths for each commit whose subject starts with test: or test(scope):.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: labelsIdentity,
        causeCode: "DOMAIN_COMMIT_LABELS_BROKEN",
        trigger:
          "A test-labelled commit in the range changes at least one non-test path.",
        guidance: { next: { kind: "instruction", text: `${repair}.` } },
        repairAction: `Repair: ${repair}.`,
        independentObservable:
          "git diff-tree lists a non-test path for a commit whose subject starts with test: or test(scope):.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: labelsIdentity,
        causeCode: "DOMAIN_COMMIT_LABELS_GIT_FAILED",
        trigger: "git could not list the range or a commit's paths.",
        guidance: {
          next: { kind: "instruction", text: commitLabelsGitRepair },
        },
        repairAction: `Repair: ${commitLabelsGitRepair}`,
        independentObservable: "A git command the gate runs exited non-zero.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: labelsIdentity,
        causeCode: "DOMAIN_COMMIT_LABELS_STAGED_UNREADABLE",
        trigger: "The message file or the staged paths could not be read.",
        guidance: {
          next: { kind: "instruction", text: stagedCommitLabelReadRepair },
        },
        repairAction: `Repair: ${stagedCommitLabelReadRepair}.`,
        independentObservable: "The file read or git diff --cached failed.",
      }),
    ],
    run: (input, context) => {
      const report = reportCommitLabels({
        root: resolveCommitRoot(input["--root"]),
        base: input["--base"] ?? "origin/main",
        head: input["--head"] ?? "HEAD",
        title: environment["PR_TITLE"],
        messageFile: input["--message-file"],
        environment,
      });
      return context.result(
        { commandIdentity: labelsIdentity, causeCode: report.causeCode },
        {
          message: report.message,
          data:
            report.data === null
              ? null
              : {
                  ...report.data,
                  refusals: report.data.refusals.map((refusal) => ({
                    ...refusal,
                    nonTestPaths: [...refusal.nonTestPaths],
                  })),
                },
          effects: noChange,
        },
      );
    },
  });
}
