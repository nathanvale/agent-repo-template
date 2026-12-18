import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  markedBlockOf,
  markedBlockRecord,
  replaceMarkedBlock,
  startBlockMarker,
} from "../../scripts/marked-block.ts";
import {
  agentDocBlocks,
  domainDocsBlockName,
  glossaryBlock,
  issueTrackerBlockName,
  pullRequestRulesBlockName,
  supportTrackerBlockName,
  triageLabelsBlockName,
} from "../../scripts/check-standards-block.ts";
import { decodeUtf8Strict } from "../shared/cli-error.ts";
import { STANDARDS_BLOCK, STANDARDS_FILE } from "../shared/recipe.ts";
import {
  blockNote,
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
  const start = startBlockMarker(STANDARDS_BLOCK);
  const written = block.replace(`${start}\n`, `${start}\n\n${blockNote()}\n`);
  return writeBlock(staging, STANDARDS_FILE, STANDARDS_BLOCK, written);
}

const agentDocText: Readonly<
  Record<(typeof agentDocBlocks)[number]["block"], () => string>
> = {
  [issueTrackerBlockName]: issueTrackerBlock,
  [supportTrackerBlockName]: supportTrackerBlock,
  [triageLabelsBlockName]: triageLabelsBlock,
  [domainDocsBlockName]: domainDocsBlock,
  [pullRequestRulesBlockName]: pullRequestRulesBlock,
};

export async function writeAgentDocBlocks(
  staging: string,
): Promise<Readonly<Record<string, string>>> {
  const records: Record<string, string> = {};
  for (const { file, block, field } of agentDocBlocks)
    records[field] = await writeBlock(
      staging,
      file,
      block,
      agentDocText[block](),
    );
  return records;
}

export async function recordGlossaryBlock(
  staging: string,
): Promise<Readonly<Record<string, string>>> {
  const { file, block, field } = glossaryBlock;
  const text = decodeUtf8Strict(await readFile(join(staging, file)), file);
  return { [field]: markedBlockRecord(markedBlockOf(text, block)) };
}
