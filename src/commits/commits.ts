import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readRepository } from "../../scripts/repository.ts";
import { decodeStrict } from "../../scripts/strict-text.ts";
import type { RefusalLine } from "../../scripts/refusal-entry.ts";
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
  stagedLabelRefusals,
  stagedRepairs,
} from "./labels.ts";
import { commitMessageFailures } from "./message.ts";
import {
  pullRequestBodyFailures,
  type PullRequestTemplate,
  pullRequestTemplatePaths,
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

type CommitLabelsOutcome =
  | {
      readonly ok: true;
      readonly checked: number;
      readonly refusals: readonly CommitLabelRefusalSummary[];
      readonly formatted: readonly RefusalLine[];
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
  template: PullRequestTemplate,
  refusals: readonly RefusalWithoutFault[],
) {
  return [
    ...commitMessageFailures(title, body),
    ...pullRequestBodyFailures(body, template),
    ...refusalFaultFailures(body, refusals),
  ];
}

function errorCode(error: unknown): unknown {
  return error instanceof Error ? Reflect.get(error, "code") : undefined;
}

function readPullRequestTemplate(root: string): PullRequestTemplate {
  for (const path of pullRequestTemplatePaths) {
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(join(root, path));
    } catch (error) {
      if (errorCode(error) === "ENOENT") continue;
      const reason = error instanceof Error ? error.message : String(error);
      return { kind: "unreadable", path, reason };
    }
    const decoded = decodeStrict(bytes);
    return decoded.kind === "ok"
      ? { kind: "found", path, text: decoded.text }
      : { kind: "unreadable", path, reason: "it is not valid UTF-8 text" };
  }
  return { kind: "none" };
}

const noTemplateNotice = `No pull request template at ${pullRequestTemplatePaths.join(", ")}, so no template sections were required.`;

export type MessageVerdict =
  | {
      readonly kind: "checked";
      readonly failures: readonly ReturnType<
        typeof evaluatePullRequestMessage
      >[number][];
      readonly notices: readonly string[];
    }
  | { readonly kind: "git-failed"; readonly reason: string };

async function refusalsWithoutFault(root: string, base: string | undefined) {
  if (base === undefined || base === "") return [];
  return await refusalsWithoutPlantedFault(root, base);
}

export async function evaluateMessage(input: {
  readonly fromEnv: boolean;
  readonly subject: string;
  readonly body: string;
  readonly root: string;
  readonly base: string | undefined;
}): Promise<MessageVerdict> {
  const { subject, body } = input;
  if (!input.fromEnv)
    return {
      kind: "checked",
      failures: evaluateCommitMessage(subject, body),
      notices: [],
    };
  let refusals;
  try {
    refusals = await refusalsWithoutFault(input.root, input.base);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { kind: "git-failed", reason };
  }
  const template = readPullRequestTemplate(input.root);
  return {
    kind: "checked",
    failures: evaluatePullRequestMessage(subject, body, template, refusals),
    notices: template.kind === "none" ? [noTemplateNotice] : [],
  };
}

export function commitLabelRepairText(): string {
  return labelRepair;
}

export const stagedCommitLabelReadRepair = stagedRepairs.read;

export const commitLabelsGitRepair =
  "fetch the base with full history (for example git fetch origin main) and correct the revision the message names, then run commits labels again.";

function evaluateStagedCommitLabel(
  root: string,
  messageFile: string,
  environment: Readonly<Record<string, string | undefined>>,
): CommitLabelsOutcome {
  const staged = stagedLabelRefusals(root, messageFile, environment);
  if (!staged.ok) return staged;
  return {
    ok: true,
    checked: 1,
    refusals: staged.refusals.map(
      ({ sha, short, subject, label, nonTestPaths }) => ({
        sha,
        short,
        subject,
        label,
        nonTestPaths,
      }),
    ),
    formatted: staged.refusals.map((refusal) =>
      formatLabelRefusal(refusal, stagedRepairs.label),
    ),
  };
}

function evaluateCommitLabels(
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
    formatted: refusals.map((refusal) => formatLabelRefusal(refusal)),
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

export type CommitLabelsRequest = {
  readonly root: string;
  readonly base: string;
  readonly head: string;
  readonly title: string | undefined;
  readonly messageFile: string | undefined;
  readonly environment: Readonly<Record<string, string | undefined>>;
};

export type CommitLabelsReport = {
  readonly causeCode:
    | "SUCCESS_UNCHANGED"
    | "DOMAIN_COMMIT_LABELS_BROKEN"
    | "DOMAIN_COMMIT_LABELS_GIT_FAILED"
    | "DOMAIN_COMMIT_LABELS_STAGED_UNREADABLE";
  readonly message: string;
  readonly data: {
    readonly checked: number;
    readonly refusals: readonly CommitLabelRefusalSummary[];
  } | null;
};

type LabelsMode = {
  readonly outcome: CommitLabelsOutcome;
  readonly scope: Readonly<Record<string, string>>;
  readonly where: string;
  readonly unreadable: CommitLabelsReport["causeCode"];
  readonly unreadableSuffix: string;
};

function labelsMode(request: CommitLabelsRequest): LabelsMode {
  const { root, base, head, messageFile } = request;
  if (messageFile !== undefined)
    return {
      outcome: evaluateStagedCommitLabel(
        root,
        messageFile,
        request.environment,
      ),
      scope: { messageFile },
      where: "the commit being made",
      unreadable: "DOMAIN_COMMIT_LABELS_STAGED_UNREADABLE",
      unreadableSuffix: "",
    };
  return {
    outcome: evaluateCommitLabels(root, base, head, request.title),
    scope: { base, head },
    where: `${base}..${head}`,
    unreadable: "DOMAIN_COMMIT_LABELS_GIT_FAILED",
    unreadableSuffix: `\nRepair: ${commitLabelsGitRepair}`,
  };
}

export function reportCommitLabels(
  request: CommitLabelsRequest,
): CommitLabelsReport {
  const mode = labelsMode(request);
  const { outcome } = mode;
  if (!outcome.ok)
    return {
      causeCode: mode.unreadable,
      message: `${outcome.reason}${mode.unreadableSuffix}`,
      data: null,
    };
  const data = {
    ...mode.scope,
    checked: outcome.checked,
    refusals: outcome.refusals,
  };
  if (outcome.refusals.length === 0)
    return {
      causeCode: "SUCCESS_UNCHANGED",
      message: `Checked ${String(outcome.checked)} commits in ${mode.where}: every test-labelled commit changes test paths only.`,
      data,
    };
  return {
    causeCode: "DOMAIN_COMMIT_LABELS_BROKEN",
    message: outcome.formatted.join("\n"),
    data,
  };
}
