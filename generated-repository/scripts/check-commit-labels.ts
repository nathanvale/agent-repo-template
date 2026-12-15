import {
  formatLabelRefusal,
  type LabelRefusal,
  labelRefusals,
  labelRepair,
  pullRequestTitleRefusals,
  type RangeCommit,
  rangeCommits,
} from "./commit-labels/labels.ts";
import { baseFetchRefusal, runEntry } from "./refusal-entry.ts";

function checkCommitLabels(): number {
  const root = process.cwd();
  const base = process.env.BASE ?? "origin/main";
  const commits: readonly RangeCommit[] = rangeCommits(root, base, "HEAD");
  const refusals: readonly LabelRefusal[] = [
    ...labelRefusals(commits),
    ...pullRequestTitleRefusals({
      root,
      base,
      head: "HEAD",
      title: process.env.PR_TITLE,
    }),
  ];
  if (refusals.length === 0) return 0;
  process.stderr.write(
    `${refusals.map(formatLabelRefusal).join("\n")}\nRepair: ${labelRepair} (bun run check:commit-labels, or BASE=<commit> bun run check:commit-labels).\n`,
  );
  return 1;
}

if (import.meta.main)
  await runEntry(baseFetchRefusal("check:commit-labels"), checkCommitLabels);
