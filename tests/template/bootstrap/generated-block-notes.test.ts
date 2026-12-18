import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  agentDocBlocks,
  standardsBlockName,
} from "../../../scripts/check-standards-block.ts";
import { markedBlockOf } from "../../../scripts/marked-block.ts";
import { proseCheckFor } from "../../../scripts/repository-glossary.ts";
import {
  ROOT,
  bootstrapCliFixture,
  invokeIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

const blockFiles = [
  "CODING_STANDARDS.md",
  "docs/agents/domain.md",
  "docs/agents/issue-tracker.md",
  "docs/agents/pull-requests.md",
  "docs/agents/support-tracker.md",
  "docs/agents/triage-labels.md",
];

const avoidingTerm = `
**Store move**:
A move of the store to its next version.
_Avoid_: upgrade, bootstrap, template, block
`;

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

async function proseCheck(destination: string) {
  const files = await Promise.all(
    blockFiles.map(async (path) => ({
      path,
      text: await readFile(join(destination, path), "utf8"),
    })),
  );
  const { refusals, warnings } = proseCheckFor(
    destination,
    files,
    false,
    [],
    false,
    true,
  );
  return { refusals: refusals.map(String), warnings: warnings.map(String) };
}

test(
  "a generated repository whose glossary avoids the template's words passes the prose gate on every file Bootstrap gives a Marked block, and still refuses its own line there",
  async () => {
    const destination = await bootstrapped("avoided-words");
    const blocks = [
      { file: "CODING_STANDARDS.md", block: standardsBlockName },
      ...agentDocBlocks,
    ];
    expect(blocks.map(({ file }) => file).sort()).toEqual(blockFiles);
    for (const { file, block } of blocks) {
      const text = await readFile(join(destination, file), "utf8");
      const note = markedBlockOf(text, block).includes(
        "Bootstrap wrote this block, and the Template upgrade rewrites it; a check refuses a hand edit inside it. Write this repository's own lines above or below it.",
      );
      expect({ file, note }).toEqual({ file, note: true });
    }
    await appendFile(join(destination, "GLOSSARY.md"), avoidingTerm);
    expect(await proseCheck(destination)).toEqual({
      refusals: [],
      warnings: [],
    });
    await appendFile(
      join(destination, "CODING_STANDARDS.md"),
      "\nWe upgrade the store weekly.\n",
    );
    const { refusals } = await proseCheck(destination);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toStartWith("CODING_STANDARDS.md:");
    expect(refusals[0]).toContain('uses "upgrade"');
  },
  processWatchdog(2),
);

test(
  "every repository path the template's glossary block names exists in a generated repository that has no decision records yet",
  async () => {
    const destination = await bootstrapped("no-decision-records");
    expect(existsSync(join(destination, "docs/adr"))).toBe(false);
    const block = markedBlockOf(
      await readFile(join(destination, "GLOSSARY.md"), "utf8"),
      "agent-repo-template-glossary",
    );
    const named = [
      ...block.matchAll(/`([^`\s]+\/[^`\s]*)`|\]\(([^)\s]+)\)/gu),
    ].map((found) => found[1] ?? found[2] ?? "");
    expect(named).toEqual(["docs/agents/domain.md"]);
    expect(
      named.filter((path) => !existsSync(join(destination, path))),
    ).toEqual([]);
  },
  processWatchdog(2),
);
