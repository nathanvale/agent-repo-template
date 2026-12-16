import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  checkRoutesBlock,
  namingRoutesBlock,
  pullRequestRulesBlock,
  turborepoBlock,
} from "../../../src/bootstrap/agents-routes.ts";
import {
  agentSkillsBlockName,
  checkRoutesBlockName,
  domainDocsBlockName,
  issueTrackerBlockName,
  namingRoutesBlockName,
  pullRequestRulesBlockName,
  pullRequestsBlockName,
  supportTrackerBlockName,
  triageLabelsBlockName,
} from "../../../scripts/check-standards-block.ts";
import {
  markedBlockOf,
  markedBlockRecord,
} from "../../../scripts/marked-block.ts";
import {
  ROOT,
  bootstrapCliFixture,
  invokeIn,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

const turborepoBlockName = "turborepo-agent-rules";

async function bootstrapped(name: string): Promise<string> {
  const destination = join(temporaryRoot(), name);
  const result = await invokeIn(ROOT, process.env, [
    "--destination",
    destination,
    "--source-packet",
    "https://example.test/packets/x.md",
    "--json",
  ]);
  expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  return destination;
}

const neverDraftRule =
  "- Open a pull request only when the work is ready for review, and never as a draft: review bots skip drafts.";

const run = (destination: string) =>
  runIn(destination, ["run", "--silent", "check:standards-block"], {});

test(
  "Bootstrap writes the generated variant of both route blocks and Turborepo's block, and records the two route hashes",
  async () => {
    const destination = await bootstrapped("routes-written");
    const text = await readFile(join(destination, "AGENTS.md"), "utf8");
    expect(markedBlockOf(text, checkRoutesBlockName)).toBe(checkRoutesBlock());
    expect(markedBlockOf(text, namingRoutesBlockName)).toBe(
      namingRoutesBlock(),
    );
    expect(markedBlockOf(text, turborepoBlockName)).toBe(turborepoBlock());
    expect(text).not.toContain("test:area");
    const stamp: unknown = JSON.parse(
      await readFile(join(destination, ".template.json"), "utf8"),
    );
    expect(Reflect.get(Object(stamp), "checkRoutesBlockSha256")).toBe(
      markedBlockRecord(checkRoutesBlock()),
    );
    expect(Reflect.get(Object(stamp), "namingRoutesBlockSha256")).toBe(
      markedBlockRecord(namingRoutesBlock()),
    );
    expect(await readFile(join(destination, "GLOSSARY.md"), "utf8")).toContain(
      "run `domain-modeling`",
    );
  },
  processWatchdog(1),
);

const anchors = [
  [
    "AGENTS.md",
    agentSkillsBlockName,
    "agentSkillsBlockSha256",
    "- Wayfinder map, frontier or claim: see [Wayfinding operations](docs/agents/issue-tracker.md#wayfinding-operations).",
  ],
  [
    "AGENTS.md",
    pullRequestsBlockName,
    "pullRequestsBlockSha256",
    "- For opening, reviewing, or merging a pull request, follow the [pull request workflow](docs/agents/pull-requests.md).",
  ],
  [
    "docs/agents/issue-tracker.md",
    issueTrackerBlockName,
    "issueTrackerBlockSha256",
    "## Wayfinding operations",
  ],
  [
    "docs/agents/support-tracker.md",
    supportTrackerBlockName,
    "supportTrackerBlockSha256",
    "5. **Report.** Name the issue in your report. The repository owner triages it: promotion to `ready-for-agent` and attaching it to a map or spec are theirs.",
  ],
  [
    "docs/agents/triage-labels.md",
    triageLabelsBlockName,
    "triageLabelsBlockSha256",
    "| `ready-for-agent` | Fully specified; an agent can build it unwatched |",
  ],
  [
    "docs/agents/domain.md",
    domainDocsBlockName,
    "domainDocsBlockSha256",
    "- **Decisions**: `docs/adr/`, when it exists, holds the decision records, one file each. Read each record that touches the area you will change.",
  ],
  [
    "docs/agents/pull-requests.md",
    pullRequestRulesBlockName,
    "pullRequestRulesBlockSha256",
    "- Merge with a method the repository's settings allow (read them with `gh repo view --json mergeCommitAllowed,squashMergeAllowed,rebaseMergeAllowed`), at the reviewed head: `gh pr merge <n> --<method> --match-head-commit <sha>`. Never merge with `--admin` or past a required check or review.",
  ],
] as const;

test(
  "Bootstrap writes the Agent skills and Pull requests blocks and each agent doc's block, and records the hash of each block as written",
  async () => {
    const destination = await bootstrapped("agent-skills-written");
    const stamp: unknown = JSON.parse(
      await readFile(join(destination, ".template.json"), "utf8"),
    );
    for (const [file, name, field, anchor] of anchors) {
      const block = markedBlockOf(
        await readFile(join(destination, file), "utf8"),
        name,
      );
      expect([name, block.split("\n").includes(anchor)]).toEqual([name, true]);
      expect([field, Reflect.get(Object(stamp), field)]).toEqual([
        field,
        markedBlockRecord(block),
      ]);
    }
    const issueTracker = await readFile(
      join(destination, "docs/agents/issue-tracker.md"),
      "utf8",
    );
    expect(issueTracker).toContain(
      "Issues for `<owner>/agent-skills-written` live in GitHub Issues.",
    );
    const pullRequests = await readFile(
      join(destination, "docs/agents/pull-requests.md"),
      "utf8",
    );
    expect(
      pullRequests.split("\n").filter((line) => /draft/i.test(line)),
    ).toEqual([neverDraftRule]);
    expect(pullRequests).toContain(
      "- Bring the branch up to date by fetching `origin` and merging `origin/main` into it. Never rebase the branch or force-push.",
    );
    expect(await run(destination)).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: "",
    });
  },
  processWatchdog(2),
);

test(
  "a generated repository's own check refuses a hand edit inside an Agent skills block, a Pull requests block and an agent doc's block",
  async () => {
    const destination = await bootstrapped("agent-doc-edits");
    const agents = join(destination, "AGENTS.md");
    const labels = join(destination, "docs/agents/triage-labels.md");
    const agentsText = await readFile(agents, "utf8");
    const labelsText = await readFile(labels, "utf8");
    await writeFile(
      agents,
      agentsText
        .replace("### Triage labels", "### Labels")
        .replace("follow the [pull request workflow]", "follow [our rules]"),
    );
    await writeFile(
      labels,
      labelsText.replace("Closed without action", "Closed by hand"),
    );
    expect(await run(destination)).toEqual({
      exitCode: 1,
      stderr: `AGENTS.md: The ${agentSkillsBlockName} block differs from the block recorded for it. Repair: restore the block; put repository rules outside it.\nAGENTS.md: The ${pullRequestsBlockName} block differs from the block recorded for it. Repair: restore the block; put repository rules outside it.\ndocs/agents/triage-labels.md: The ${triageLabelsBlockName} block differs from the block recorded for it. Repair: restore the block; put repository rules outside it.\n`,
      stdout: "",
    });
  },
  processWatchdog(2),
);

test("the pull request rules mention a draft only to forbid one", () => {
  const draftLines = pullRequestRulesBlock()
    .split("\n")
    .filter((line) => /draft/i.test(line));
  expect(draftLines).toEqual([neverDraftRule]);
});

test(
  "RB.a a generated repository's own check passes its blocks, refuses a differing END marker and changed owner text, and passes text outside the blocks and a renamed check script no route names",
  async () => {
    const destination = await bootstrapped("routes-command");
    const file = join(destination, "AGENTS.md");
    const text = await readFile(file, "utf8");
    expect(await run(destination)).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: "",
    });
    await writeFile(file, `${text}\nThis repository's own text.\n`);
    expect(await run(destination)).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: "",
    });
    await writeFile(
      file,
      text.replace(
        `<!-- END:${checkRoutesBlockName} -->`,
        `<!-- END:${checkRoutesBlockName}-x -->`,
      ),
    );
    expect(await run(destination)).toEqual({
      exitCode: 1,
      stderr: `AGENTS.md: The ${checkRoutesBlockName} block needs exactly one whole line <!-- BEGIN:${checkRoutesBlockName} --> and one whole line <!-- END:${checkRoutesBlockName} -->, and has 1 and 0. Repair: restore the block; put repository rules outside it.\n`,
      stdout: "",
    });
    await writeFile(
      file,
      text.replace("`taxonomy-design`", "`glossary-design`"),
    );
    expect(await run(destination)).toEqual({
      exitCode: 1,
      stderr: `AGENTS.md: The ${namingRoutesBlockName} block differs from the block recorded for it. Repair: restore the block; put repository rules outside it.\n`,
      stdout: "",
    });
    await writeFile(file, text);
    const manifestFile = join(destination, "package.json");
    const manifest = await readFile(manifestFile, "utf8");
    await writeFile(manifestFile, manifest.replace('"check":', '"check:all":'));
    expect(await run(destination)).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: "",
    });
  },
  processWatchdog(1),
);
