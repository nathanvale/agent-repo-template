const closingKeyword = String.raw`(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)`;
const repositoryReference = String.raw`(?:[\w.-]+\/[\w.-]+)?#\d+(?!\w)`;
const issueReference = String.raw`(?:${repositoryReference}|https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+(?!\w))`;
const closingKeywordPattern = new RegExp(
  String.raw`\b${closingKeyword}:?\s+${issueReference}`,
  "gi",
);
const closingLinePattern = new RegExp(
  String.raw`^${closingKeyword}:?\s+${issueReference}`,
  "i",
);
const closesLinePattern = new RegExp(
  String.raw`^closes ${repositoryReference}`,
  "i",
);
const partOfLinePattern = new RegExp(
  String.raw`^Part of ${repositoryReference}`,
);
const noTicketLinePattern = /^No ticket:(.*)$/;
const noFaultLinePattern = /^(?:[-*+]\s+)?no-fault:(.*)$/;
const noFaultPattern = /^\s*`?([^`\s]+?)`?:(.*)$/;
const htmlCommentPattern = /<!--[\s\S]*?(?:-->|$)/g;
const htmlTagPattern = /<[^>]*>/g;
const ticketPlaceholder = "Closes #<ticket number>";
const decisionHeading = "Decisions in this change";

const ticketLineRepair =
  "put the ticket on a line of its own as `Closes #N` (or `Part of #N` when this pull request does not finish it), or, for a pull request with no ticket (a release, a Pin move), a line `No ticket: <reason>`";
const strayClosingKeywordRepair =
  "put each issue this pull request closes on a line of its own (`Closes #N`), and reword any other mention so no closing keyword sits right before the reference (for example `leaves #N open`)";
const decisionSectionRepair = `add a \`## ${decisionHeading}\` section holding the questions from \`bunx fallow decision-surface --base origin/main --format json --quiet\` and their answers (\`None.\` when it lists none)`;

const noFaultTemplate = "no-fault: <file>: <reason>";
const noFaultLineRepair = `write each \`${noFaultTemplate}\` line with the path of the refused file and the reason no planted fault can show its refusal, or delete it`;

export type PullRequestBodyFailure = {
  readonly rule:
    | "ticket-line"
    | "stray-closing-keyword"
    | "decision-section"
    | "no-fault-line"
    | "refusal-fault";
  readonly detail: string;
  readonly repair: string;
};

type RenderedBody = {
  readonly text: string;
  readonly visibleLines: readonly string[];
  readonly headings: readonly string[];
};

function renderBody(body: string): RenderedBody {
  const headings: string[] = [];
  const block = (children: string) => `${children}\n`;
  const text = Bun.markdown.render(body, {
    heading: (children: string) => {
      headings.push(children.trim());
      return block(children);
    },
    paragraph: block,
    listItem: block,
    tr: block,
    th: (children: string) => `${children} `,
    td: (children: string) => `${children} `,
    html: (children: string) => children,
    code: () => "",
    codespan: () => "",
    hr: () => "",
  });
  const trimmed = (lines: string) =>
    lines.split("\n").map((line) => line.trim());
  return {
    text: trimmed(text).join("\n"),
    visibleLines: trimmed(text.replace(htmlCommentPattern, "")),
    headings,
  };
}

function noTicketReason(line: string): string | undefined {
  return noTicketLinePattern.exec(line)?.[1];
}

function isTicketLine(line: string): boolean {
  const reason = noTicketReason(line);
  if (reason !== undefined)
    return reason.replace(htmlTagPattern, "").trim() !== "";
  return closesLinePattern.test(line) || partOfLinePattern.test(line);
}

function isUnfilledTicketLine(line: string): boolean {
  if (line === ticketPlaceholder) return true;
  const reason = noTicketReason(line);
  return reason !== undefined && reason.trim() !== "" && !isTicketLine(line);
}

function lineHolding(text: string, index: number): string {
  const start = text.lastIndexOf("\n", index - 1) + 1;
  const end = text.indexOf("\n", index);
  return text.slice(start, end === -1 ? undefined : end);
}

function isInsideComment(text: string, index: number): boolean {
  return [...text.matchAll(htmlCommentPattern)].some(
    (comment) =>
      comment.index <= index && index < comment.index + comment[0].length,
  );
}

function isOnClosingLine(text: string, index: number): boolean {
  return (
    !isInsideComment(text, index) &&
    closingLinePattern.test(lineHolding(text, index))
  );
}

function ticketLineFailure({
  visibleLines,
}: RenderedBody): PullRequestBodyFailure | undefined {
  if (visibleLines.some(isTicketLine)) return undefined;
  const unfilled = visibleLines.find(isUnfilledTicketLine);
  return {
    rule: "ticket-line",
    detail:
      unfilled === undefined
        ? "Pull request body has no visible line of its own that starts `Closes #N`, `Part of #N` or `No ticket: <reason>`."
        : `Pull request body keeps the unfilled template line \`${unfilled}\`.`,
    repair: ticketLineRepair,
  };
}

function strayClosingKeywordFailure({
  text,
}: RenderedBody): PullRequestBodyFailure | undefined {
  const strays = [...text.matchAll(closingKeywordPattern)]
    .filter((match) => !isOnClosingLine(text, match.index))
    .map((match) => JSON.stringify(match[0]));
  if (strays.length === 0) return undefined;
  return {
    rule: "stray-closing-keyword",
    detail: `Pull request body puts a closing keyword before an issue reference inside a line, so GitHub closes that issue on merge: ${strays.join(", ")}.`,
    repair: strayClosingKeywordRepair,
  };
}

function decisionSectionFailure({
  headings,
}: RenderedBody): PullRequestBodyFailure | undefined {
  if (headings.includes(decisionHeading)) return undefined;
  return {
    rule: "decision-section",
    detail: `Pull request body has no heading "${decisionHeading}".`,
    repair: decisionSectionRepair,
  };
}

type NoFaultLine = {
  readonly line: string;
  readonly file: string | undefined;
};

function filled(text: string): boolean {
  return text.replace(htmlTagPattern, "").trim() !== "";
}

function noFaultLinesOf(body: string): readonly NoFaultLine[] {
  return body
    .replace(htmlCommentPattern, "")
    .split("\n")
    .flatMap((raw) => {
      const line = raw.trim();
      const rest = noFaultLinePattern.exec(line)?.[1];
      if (rest === undefined) return [];
      const [, file = "", reason = ""] = noFaultPattern.exec(rest) ?? [];
      return [
        { line, file: filled(file) && filled(reason) ? file : undefined },
      ];
    });
}

function noFaultLineFailure(body: string): PullRequestBodyFailure | undefined {
  const unfilled = noFaultLinesOf(body)
    .filter(({ file }) => file === undefined)
    .map(({ line }) => `\`${line}\``);
  if (unfilled.length === 0) return undefined;
  return {
    rule: "no-fault-line",
    detail: `Pull request body holds a no-fault line with no file or no filled-in reason: ${unfilled.join(", ")}.`,
    repair: noFaultLineRepair,
  };
}

export type RefusalWithoutFault = {
  readonly file: string;
  readonly line: number;
};

export function refusalFaultFailures(
  body: string,
  refusals: readonly RefusalWithoutFault[],
): readonly PullRequestBodyFailure[] {
  const excused = new Set(noFaultLinesOf(body).map(({ file }) => file));
  const unexcused = refusals.filter(({ file }) => !excused.has(file));
  if (unexcused.length === 0) return [];
  const files = [...new Set(unexcused.map(({ file }) => file))];
  return [
    {
      rule: "refusal-fault",
      detail: `A new or changed refusal has no planted fault whose patch targets its file: ${unexcused.map(({ file, line }) => `${file}:${String(line)}`).join(", ")}.`,
      repair: `give each refusal a planted fault whose patch removes its guard (\`bun src/cli.ts planted-fault add\`), or, when no planted fault can show it, add ${files.map((file) => `\`no-fault: ${file}: <reason>\``).join(", ")} to the pull request body`,
    },
  ];
}

export function pullRequestBodyFailures(
  body: string,
): readonly PullRequestBodyFailure[] {
  const rendered = renderBody(body);
  return [
    ticketLineFailure(rendered),
    strayClosingKeywordFailure(rendered),
    decisionSectionFailure(rendered),
    noFaultLineFailure(body),
  ].filter((failure) => failure !== undefined);
}
