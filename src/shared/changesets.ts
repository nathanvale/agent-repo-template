export const ACTION_LINE = /^Action: \S/;

export function isMajorWithoutAction(changeset: {
  readonly releases: readonly { readonly type: string }[];
  readonly summary: string;
}): boolean {
  return (
    changeset.releases.some((release) => release.type === "major") &&
    !changeset.summary
      .split("\n")
      .slice(1)
      .some((line) => ACTION_LINE.test(line))
  );
}

export type TemplateChangesetEntry = {
  readonly file: string;
  readonly level: "major" | "minor" | "patch" | "none";
  readonly summary: string;
  readonly action: string | null;
};

const LEVEL_ORDER: readonly TemplateChangesetEntry["level"][] = [
  "major",
  "minor",
  "patch",
  "none",
];

const LEVEL_HEADINGS: readonly (readonly [
  TemplateChangesetEntry["level"],
  string,
])[] = [
  ["major", "MAJOR"],
  ["minor", "Minor"],
  ["patch", "Patch"],
  ["none", "No consumer effect"],
];

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function compareChangesetEntries(
  left: TemplateChangesetEntry,
  right: TemplateChangesetEntry,
): number {
  const rankDelta =
    LEVEL_ORDER.indexOf(left.level) - LEVEL_ORDER.indexOf(right.level);
  return rankDelta !== 0 ? rankDelta : compareCodeUnits(left.file, right.file);
}

function summaryWithoutAction(summary: string): string {
  const lines = summary
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line, index) => index === 0 || !ACTION_LINE.test(line));
  const text = lines.join(" ").replace(/\s+/g, " ").trim();
  return text === "" ? "(no summary)" : text;
}

export function formatChangesetLines(
  entries: readonly TemplateChangesetEntry[],
): readonly string[] {
  const ordered = [...entries].sort(compareChangesetEntries);
  return LEVEL_HEADINGS.flatMap(([level, heading]) => {
    const items = ordered.filter((entry) => entry.level === level);
    if (items.length === 0) return [];
    const lines = [`${heading} (${items.length}):`];
    for (const entry of items) {
      lines.push(`  - ${summaryWithoutAction(entry.summary)} (${entry.file})`);
      if (entry.action !== null) {
        lines.push(`    Action: ${entry.action}`);
      }
    }
    return lines;
  });
}
