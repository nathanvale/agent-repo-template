import {
  describeBreach,
  type LabelBreach,
  labelBreaches,
  type LabelledCommit,
  labelRepair,
  rangeCommits,
} from "./commit-labels/labels.ts";

const base = process.env.BASE ?? "origin/main";
const commits: readonly LabelledCommit[] = rangeCommits(
  process.cwd(),
  base,
  "HEAD",
);
const breaches: readonly LabelBreach[] = labelBreaches(commits);

if (breaches.length > 0) {
  process.stderr.write(
    `${breaches.map(describeBreach).join("\n")}\nRepair: ${labelRepair} (bun run check:commit-labels, or BASE=<commit> bun run check:commit-labels).\n`,
  );
  process.exitCode = 1;
}
