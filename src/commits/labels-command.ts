import { resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../causes.ts";
import { noChange, readOnlyDefaults, rootOption } from "../command-words.ts";
import { checkoutRoot } from "../programs.ts";
import {
  formatLabelRefusal,
  labelRefusals,
  labelRepair,
  pullRequestTitleRefusals,
  rangeCommits,
} from "./labels.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.commits.labels";
const gitRepair =
  "fetch the base with full history (for example git fetch origin main) and correct the revision the message names, then run commits labels again.";

const revisionValue = {
  kind: "string",
  minLength: 1,
  maxLength: 256,
  choices: null,
  pattern: null,
} as const;

const baseOption = {
  name: "--base",
  aliases: [],
  summary:
    "Git revision the range starts after (default origin/main); commits reachable from it are not judged.",
  required: false,
  repeatable: false,
  value: revisionValue,
} as const;

const headOption = {
  name: "--head",
  aliases: [],
  summary: "Git revision the range ends at (default HEAD).",
  required: false,
  repeatable: false,
  value: revisionValue,
} as const;

export function commitsLabelsCommand(
  environment: Readonly<Record<string, string | undefined>> = process.env,
) {
  return command({
    identity,
    route: ["commits", "labels"],
    summary:
      "Refuse any commit in base..head whose conventional commit type (test) promises test paths only but which changes a non-test path, naming the commit and each offending path.",
    input: {
      arguments: [],
      options: [baseOption, headOption, rootOption],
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
          "Every test-labelled commit in the range changes test paths only.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "git diff-tree lists only test paths for each commit whose subject starts with test: or test(scope):.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_COMMIT_LABELS_BROKEN",
        trigger:
          "A test-labelled commit in the range changes at least one non-test path.",
        guidance: {
          next: { kind: "instruction", text: `${labelRepair}.` },
        },
        repairAction: `Repair: ${labelRepair}.`,
        independentObservable:
          "git diff-tree lists a non-test path for a commit whose subject starts with test: or test(scope):.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_COMMIT_LABELS_GIT_FAILED",
        trigger: "git could not list the range or a commit's paths.",
        guidance: { next: { kind: "instruction", text: gitRepair } },
        repairAction: `Repair: ${gitRepair}`,
        independentObservable: "A git command the gate runs exited non-zero.",
      }),
    ],
    run: (input, context) => {
      const root = resolve(input["--root"] ?? checkoutRoot);
      const base = input["--base"] ?? "origin/main";
      const head = input["--head"] ?? "HEAD";
      let commits;
      let titleRefusals;
      try {
        commits = rangeCommits(root, base, head);
        titleRefusals = pullRequestTitleRefusals({
          root,
          base,
          head,
          title: environment["PR_TITLE"],
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_COMMIT_LABELS_GIT_FAILED",
          },
          {
            message: `${reason}\nRepair: ${gitRepair}`,
            data: null,
            effects: noChange,
          },
        );
      }
      const refusals = [...labelRefusals(commits), ...titleRefusals];
      if (refusals.length === 0)
        return context.result(
          { commandIdentity: identity, causeCode: succeeded },
          {
            message: `Checked ${String(commits.length)} commits in ${base}..${head}: every test-labelled commit changes test paths only.`,
            data: { base, head, checked: commits.length, refusals: [] },
            effects: noChange,
          },
        );
      return context.result(
        { commandIdentity: identity, causeCode: "DOMAIN_COMMIT_LABELS_BROKEN" },
        {
          message: `${refusals.map(formatLabelRefusal).join("\n")}\nRepair: ${labelRepair}.`,
          data: {
            base,
            head,
            checked: commits.length,
            refusals: refusals.map(
              ({ sha, short, subject, label, nonTestPaths }) => ({
                sha,
                short,
                subject,
                label,
                nonTestPaths,
              }),
            ),
          },
          effects: noChange,
        },
      );
    },
  });
}
