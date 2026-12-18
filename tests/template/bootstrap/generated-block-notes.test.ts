import { expect, test } from "bun:test";
import { appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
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
    const destination = join(temporaryRoot(), "avoided-words");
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
