import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  markedBlockOf,
  markedBlockRecord,
  replaceMarkedBlock,
} from "../../scripts/marked-block.ts";
import {
  domainDocsBlockName,
  issueTrackerBlockName,
  pullRequestRulesBlockName,
  supportTrackerBlockName,
  triageLabelsBlockName,
} from "../../scripts/check-standards-block.ts";
import { decodeUtf8Strict } from "../shared/cli-error.ts";
import { STANDARDS_BLOCK, STANDARDS_FILE } from "../shared/recipe.ts";
import {
  domainDocsBlock,
  issueTrackerBlock,
  pullRequestRulesBlock,
  supportTrackerBlock,
  triageLabelsBlock,
} from "./agents-routes.ts";

async function writeBlock(
  staging: string,
  file: string,
  name: string,
  block: string,
): Promise<string> {
  const path = join(staging, file);
  await writeFile(
    path,
    replaceMarkedBlock(
      decodeUtf8Strict(await readFile(path), file),
      name,
      block,
    ),
  );
  return markedBlockRecord(block);
}

export async function writeStandardsBlock(
  templateRoot: string,
  staging: string,
): Promise<string> {
  const block = markedBlockOf(
    decodeUtf8Strict(
      await readFile(join(templateRoot, STANDARDS_FILE)),
      STANDARDS_FILE,
    ),
    STANDARDS_BLOCK,
  );
  return writeBlock(staging, STANDARDS_FILE, STANDARDS_BLOCK, block);
}

export async function writeAgentDocBlocks(staging: string) {
  const write = (file: string, name: string, block: string) =>
    writeBlock(staging, `docs/agents/${file}`, name, block);
  return {
    issueTrackerBlockSha256: await write(
      "issue-tracker.md",
      issueTrackerBlockName,
      issueTrackerBlock(),
    ),
    supportTrackerBlockSha256: await write(
      "support-tracker.md",
      supportTrackerBlockName,
      supportTrackerBlock(),
    ),
    triageLabelsBlockSha256: await write(
      "triage-labels.md",
      triageLabelsBlockName,
      triageLabelsBlock(),
    ),
    domainDocsBlockSha256: await write(
      "domain.md",
      domainDocsBlockName,
      domainDocsBlock(),
    ),
    pullRequestRulesBlockSha256: await write(
      "pull-requests.md",
      pullRequestRulesBlockName,
      pullRequestRulesBlock(),
    ),
  };
}
