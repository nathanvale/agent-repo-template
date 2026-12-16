import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  agentSkillsBlock,
  checkRoutesBlock,
  namingRoutesBlock,
  pullRequestsBlock,
  turborepoBlock,
  domainDocsBlock,
  issueTrackerBlock,
  pullRequestRulesBlock,
  supportTrackerBlock,
  triageLabelsBlock,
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

const agentDocs = [
  [
    "issue-tracker.md",
    issueTrackerBlockName,
    issueTrackerBlock(),
    "issueTrackerBlockSha256",
  ],
  [
    "support-tracker.md",
    supportTrackerBlockName,
    supportTrackerBlock(),
    "supportTrackerBlockSha256",
  ],
  [
    "triage-labels.md",
    triageLabelsBlockName,
    triageLabelsBlock(),
    "triageLabelsBlockSha256",
  ],
  [
    "domain.md",
    domainDocsBlockName,
    domainDocsBlock(),
    "domainDocsBlockSha256",
  ],
  [
    "pull-requests.md",
    pullRequestRulesBlockName,
    pullRequestRulesBlock(),
    "pullRequestRulesBlockSha256",
  ],
] as const;

test(
  "Bootstrap writes the Agent skills and Pull requests blocks and each agent doc's block, and records every block hash",
  async () => {
    const destination = await bootstrapped("agent-skills-written");
    const text = await readFile(join(destination, "AGENTS.md"), "utf8");
    expect(markedBlockOf(text, agentSkillsBlockName)).toBe(agentSkillsBlock());
    expect(markedBlockOf(text, pullRequestsBlockName)).toBe(
      pullRequestsBlock(),
    );
    const stamp: unknown = JSON.parse(
      await readFile(join(destination, ".template.json"), "utf8"),
    );
    expect([
      Reflect.get(Object(stamp), "agentSkillsBlockSha256"),
      Reflect.get(Object(stamp), "pullRequestsBlockSha256"),
    ]).toEqual([
      markedBlockRecord(agentSkillsBlock()),
      markedBlockRecord(pullRequestsBlock()),
    ]);
    for (const [file, name, block, field] of agentDocs) {
      const doc = await readFile(
        join(destination, "docs/agents", file),
        "utf8",
      );
      expect([file, markedBlockOf(doc, name)]).toEqual([file, block]);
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
    expect(await run(destination)).toEqual({
      exitCode: 0,
      stderr: "",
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
