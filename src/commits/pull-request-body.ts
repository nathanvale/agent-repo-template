const closingKeyword = String.raw`(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)`;
const repositoryReference = String.raw`(?:[\w.-]+\/[\w.-]+)?#\d+(?!\w)`;
const issueReference = String.raw`(?:${repositoryReference}|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+(?!\w))`;
const closingKeywordPattern = new RegExp(
  String.raw`\b${closingKeyword}:?\s+${issueReference}`,
  "gi",
);
const ticketLinePattern = new RegExp(
  String.raw`^(?:(?:Closes|Part of) ${repositoryReference}|No ticket: \S)`,
);
const ticketPlaceholder = "Closes #<ticket number>";
const decisionHeading = "Decisions in this change";

const ticketLineRepair =
  "put the ticket on a line of its own as `Closes #N` (or `Part of #N` when this pull request does not finish it), or, for a pull request with no ticket (a release, a Pin move), a line `No ticket: <reason>`";
const strayClosingKeywordRepair =
  "put each issue this pull request closes on a line of its own (`Closes #N`), and reword any other mention so no closing keyword sits right before the reference (for example `leaves #N open`)";
const decisionSectionRepair = `add a \`## ${decisionHeading}\` section holding the questions from \`bunx fallow decision-surface --base origin/main --format json --quiet\` and their answers (\`None.\` when it lists none)`;

export type PullRequestBodyFailure = {
  readonly rule: "ticket-line" | "stray-closing-keyword" | "decision-section";
  readonly detail: string;
  readonly repair: string;
};

type RenderedBody = {
  readonly lines: readonly string[];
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
  return {
    lines: text.split("\n").map((line) => line.trim()),
    headings,
  };
}

function ticketLineFailure({
  lines,
}: RenderedBody): PullRequestBodyFailure | undefined {
  if (lines.some((line) => ticketLinePattern.test(line))) return undefined;
  return {
    rule: "ticket-line",
    detail: lines.includes(ticketPlaceholder)
      ? `Pull request body keeps the unfilled template line \`${ticketPlaceholder}\`.`
      : "Pull request body has no line of its own that starts `Closes #N`, `Part of #N` or `No ticket: <reason>`.",
    repair: ticketLineRepair,
  };
}

function strayClosingKeywordFailure({
  lines,
}: RenderedBody): PullRequestBodyFailure | undefined {
  const strays = lines.flatMap((line) =>
    [...line.matchAll(closingKeywordPattern)]
      .filter((match) => match.index !== 0)
      .map((match) => JSON.stringify(match[0])),
  );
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

export function pullRequestBodyFailures(
  body: string,
): readonly PullRequestBodyFailure[] {
  const rendered = renderBody(body);
  return [
    ticketLineFailure(rendered),
    strayClosingKeywordFailure(rendered),
    decisionSectionFailure(rendered),
  ].filter((failure) => failure !== undefined);
}
