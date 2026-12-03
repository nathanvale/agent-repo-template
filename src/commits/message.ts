const dashPattern = /[\u2013\u2014]/;
export const dashRepair =
  "replace the dash with a full stop, comma, colon or `to`";
const subjectTypeRepair =
  "start the subject with a conventional commit type such as `feat:`, `fix:`, `chore:` or `docs:`, followed by a space and summary";

const conventionalSubjectPattern =
  /^(?:feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\([^()\r\n]+\))?!?: \S/;
const openingFencePattern = /^ {0,3}(`{3,})[^`]*$/;
const closingFencePattern = /^ {0,3}(`{3,})[ \t]*$/;

function findClosingFence(text: string, from: number, fence: string): number {
  let search = from;
  while (search < text.length) {
    const found = text.indexOf(fence, search);
    if (found === -1) return -1;
    if (text[found - 1] !== "`" && text[found + fence.length] !== "`")
      return found;
    search = found + 1;
  }
  return -1;
}

function isClosingFence(line: string, openerLength: number): boolean {
  const match = closingFencePattern.exec(line);
  return match !== null && (match[1]?.length ?? 0) >= openerLength;
}

function stripInlineBackticks(text: string): string {
  let stripped = "";
  let index = 0;
  while (index < text.length) {
    if (text[index] !== "`") {
      stripped += text[index];
      index += 1;
      continue;
    }
    let end = index;
    while (text[end] === "`") end += 1;
    const fence = text.slice(index, end);
    const close = findClosingFence(text, end, fence);
    if (close === -1) {
      stripped += fence;
      index = end;
    } else {
      index = close + fence.length;
    }
  }
  return stripped;
}

function findClosingFenceLine(
  lines: readonly string[],
  from: number,
  openerLength: number,
): number {
  for (let scan = from; scan < lines.length; scan += 1)
    if (isClosingFence(lines[scan] ?? "", openerLength)) return scan;
  return -1;
}

function flushInlineChunk(chunks: string[], current: string[]): void {
  if (current.length === 0) return;
  chunks.push(stripInlineBackticks(current.join("\n")));
  current.length = 0;
}

function stripFencedAndInlineBackticks(body: string): string {
  const lines = body.split(/\r?\n/);
  const chunks: string[] = [];
  const current: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const opened = openingFencePattern.exec(line);
    if (opened === null) {
      current.push(line);
      index += 1;
      continue;
    }
    flushInlineChunk(chunks, current);
    const closeIndex = findClosingFenceLine(
      lines,
      index + 1,
      opened[1]?.length ?? 0,
    );
    if (closeIndex === -1) {
      chunks.push(line);
      index += 1;
    } else {
      index = closeIndex + 1;
    }
  }
  flushInlineChunk(chunks, current);
  return chunks.join("\n");
}

export function commitMessageDashFailure(
  subject: string,
  body: string,
): string | undefined {
  const places: string[] = [];
  if (dashPattern.test(stripInlineBackticks(subject))) places.push("subject");
  if (dashPattern.test(stripFencedAndInlineBackticks(body)))
    places.push("body");
  if (places.length === 0) return undefined;
  return `Commit message contains an em dash or en dash outside backticks in its ${places.join(" and ")}.`;
}

function commitSubjectTypeFailure(subject: string): string | undefined {
  if (subject.trim() === "") return "Commit subject is empty.";
  if (/[\r\n]/.test(subject)) return "Commit subject must be a single line.";
  if (!conventionalSubjectPattern.test(subject))
    return "Commit subject does not start with a conventional commit type (for example `feat:`, `fix:`, `chore:` or `docs:`).";
  return undefined;
}

export type CommitMessageFailure = {
  readonly rule: "subject-type" | "dash";
  readonly detail: string;
  readonly repair: string;
};

export function commitMessageFailures(
  subject: string,
  body: string,
): readonly CommitMessageFailure[] {
  const failures: CommitMessageFailure[] = [];
  const typeFailure = commitSubjectTypeFailure(subject);
  if (typeFailure !== undefined)
    failures.push({
      rule: "subject-type",
      detail: typeFailure,
      repair: subjectTypeRepair,
    });
  const dashFailure = commitMessageDashFailure(subject, body);
  if (dashFailure !== undefined)
    failures.push({
      rule: "dash",
      detail: dashFailure,
      repair: dashRepair,
    });
  return failures;
}
