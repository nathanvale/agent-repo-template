import { resolve } from "node:path";
import { readRepository } from "../../scripts/repository.ts";
import { refusalsWithoutPlantedFault } from "../planted-faults/planted-faults.ts";
import { withStopSignals } from "../shared/stop-signals.ts";
import { checkoutRoot } from "../shared/programs.ts";
import type { Active, Run } from "./check.ts";
import { checkRange, UnresolvedRevision, type Verdict } from "./check-range.ts";
import {
  formatLabelRefusal,
  labelRefusals,
  labelRepair,
  pullRequestTitleRefusals,
  rangeCommits,
} from "./labels.ts";
import { commitMessageFailures } from "./message.ts";
import {
  pullRequestBodyFailures,
  type RefusalWithoutFault,
  refusalFaultFailures,
} from "./pull-request-body.ts";

export type CommitCheckPart = { readonly text: string; readonly log: boolean };

export type CommitRangeVerdict =
  | Verdict
  | "git-failed"
  | "revision-missing"
  | "stopped";

export type CommitLabelRefusalSummary = {
  readonly sha: string;
  readonly short: string;
  readonly subject: string;
  readonly label: string;
  readonly nonTestPaths: readonly string[];
};

export type CommitLabelsOutcome =
  | {
      readonly ok: true;
      readonly checked: number;
      readonly refusals: readonly CommitLabelRefusalSummary[];
      readonly formatted: readonly string[];
    }
  | { readonly ok: false; readonly reason: string };

export function resolveCommitRoot(rootOption: string | undefined): string {
  return resolve(rootOption ?? checkoutRoot);
}

function bounded(text: string, room: number): string {
  const flat = text.trimEnd();
  return flat.length > room ? `...${flat.slice(flat.length - room + 3)}` : flat;
}

export function fittedCommitOutput(
  parts: readonly CommitCheckPart[],
  room: number,
): string {
  const logs = parts.filter((part) => part.log).length;
  const fixed = parts.reduce(
    (total, part) => total + (part.log ? 0 : part.text.length),
    0,
  );
  const share = Math.max(0, Math.floor((room - fixed) / Math.max(logs, 1)) - 1);
  const text = parts
    .map((part) => (part.log ? `${bounded(part.text, share)}\n` : part.text))
    .join("");
  return bounded(text, room);
}

export async function runCommitRangeCheck(
  root: string,
  range: readonly string[],
): Promise<{
  readonly verdict: CommitRangeVerdict;
  readonly parts: readonly CommitCheckPart[];
}> {
  const active: Active = {};
  const parts: CommitCheckPart[] = [];
  let verdict: CommitRangeVerdict;
  try {
    const run: Run = {
      root,
      fixedPoint:
        process.env.CHECK_COMMITS_SINCE ||
        readRepository(root).checkCommitsSince,
      active,
      write: (text) => parts.push({ text, log: false }),
      writeLog: (text) => parts.push({ text, log: true }),
    };
    verdict = (await withStopSignals(active, () => checkRange(range, run)))
      .verdict;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    parts.push({ text: `${reason}\n`, log: false });
    verdict =
      active.stoppedBy !== undefined
        ? "stopped"
        : error instanceof UnresolvedRevision
          ? "revision-missing"
          : "git-failed";
  }
  return { verdict, parts };
}

function evaluateCommitMessage(subject: string, body: string) {
  return commitMessageFailures(subject, body);
}

function evaluatePullRequestMessage(
  title: string,
  body: string,
  refusals: readonly RefusalWithoutFault[] = [],
) {
  return [
    ...commitMessageFailures(title, body),
    ...pullRequestBodyFailures(body),
    ...refusalFaultFailures(body, refusals),
  ];
}

export type MessageVerdict =
  | {
      readonly kind: "checked";
      readonly failures: readonly ReturnType<
        typeof evaluatePullRequestMessage
      >[number][];
    }
  | { readonly kind: "git-failed"; readonly reason: string };

function refusalsWithoutFault(root: string, base: string | undefined) {
  if (base === undefined || base === "") return [];
  return refusalsWithoutPlantedFault(root, base);
}

export function evaluateMessage(input: {
  readonly fromEnv: boolean;
  readonly subject: string;
  readonly body: string;
  readonly root: string;
  readonly base: string | undefined;
}): MessageVerdict {
  const { subject, body } = input;
  if (!input.fromEnv)
    return { kind: "checked", failures: evaluateCommitMessage(subject, body) };
  let refusals;
  try {
    refusals = refusalsWithoutFault(input.root, input.base);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { kind: "git-failed", reason };
  }
  return {
    kind: "checked",
    failures: evaluatePullRequestMessage(subject, body, refusals),
  };
}

export function commitLabelRepairText(): string {
  return labelRepair;
}

export function evaluateCommitLabels(
  root: string,
  base: string,
  head: string,
  title: string | undefined,
): CommitLabelsOutcome {
  let commits;
  let titleRefusals;
  try {
    commits = rangeCommits(root, base, head);
    titleRefusals = pullRequestTitleRefusals({ root, base, head, title });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, reason };
  }
  const refusals = [...labelRefusals(commits), ...titleRefusals];
  return {
    ok: true,
    checked: commits.length,
    refusals: refusals.map(({ sha, short, subject, label, nonTestPaths }) => ({
      sha,
      short,
      subject,
      label,
      nonTestPaths,
    })),
    formatted: refusals.map(formatLabelRefusal),
  };
}

export const subjectOption = {
  name: "--subject",
  aliases: [],
  summary: "Commit subject or pull request title to check.",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 0,
    maxLength: 65_536,
    choices: null,
    pattern: null,
  },
} as const;

export const bodyOption = {
  name: "--body",
  aliases: [],
  summary: "Commit or pull request body to check.",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 0,
    maxLength: 1_000_000,
    choices: null,
    pattern: null,
  },
} as const;

export const fromEnvOption = {
  name: "--from-env",
  aliases: [],
  summary:
    "Read the subject from PR_TITLE and the body from PR_BODY, and also apply the pull request body rules. When PR_BASE names the branch the pull request merges into, also refuse a new or changed Repair: refusal in src/, scripts/ or generated-repository/ whose file no planted fault patches and no no-fault: <file>: <reason> line names.",
  required: false,
  repeatable: false,
  value: null,
} as const;
