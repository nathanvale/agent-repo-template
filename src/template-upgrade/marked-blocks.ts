import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  agentDocBlocks,
  agentSkillsBlockName,
  checkRoutesBlockName,
  glossaryBlock,
  namingRoutesBlockName,
  pullRequestsBlockName,
  upgradeRoutesBlockName,
} from "../../scripts/check-standards-block.ts";
import {
  endMarker,
  markedBlockOf,
  replaceMarkedBlock,
  startBlockMarker,
} from "../../scripts/marked-block.ts";
import { decodeUtf8Strict } from "../shared/cli-error.ts";
import { STANDARDS_BLOCK, STANDARDS_FILE } from "../shared/recipe.ts";
import type { TreeEntry } from "./tree.ts";

const AGENTS_FILE = "AGENTS.md";
const TEMPLATE_SOURCE_HEX_LINE = /^Template source: ([0-9a-f]{40})\r?\n/m;

const templateBlocks: ReadonlyMap<string, readonly string[]> = new Map([
  [STANDARDS_FILE, [STANDARDS_BLOCK]],
  [
    AGENTS_FILE,
    [
      checkRoutesBlockName,
      namingRoutesBlockName,
      upgradeRoutesBlockName,
      agentSkillsBlockName,
      pullRequestsBlockName,
    ],
  ],
  ...[...agentDocBlocks, glossaryBlock].map(
    ({ file, block }): [string, readonly string[]] => [file, [block]],
  ),
]);

const blockAddedToRepositoryOwnedFile: ReadonlySet<string> = new Set([
  glossaryBlock.file,
]);

const UNMARKED_TEMPLATE_UPGRADES_SECTION =
  /^## Template upgrades\r?\n[\s\S]*?(?=\r?\n\r?\n(?:## |<!-- BEGIN:)|(?![\s\S]))/m;

export type MarkedBlocksMerge = {
  readonly outcome:
    | "merge"
    | "take"
    | "already-applied"
    | "untouched"
    | "conflict";
  readonly reason?: string;
};

type NamedBlock = { readonly name: string; readonly block: string };

function textOf(entry: TreeEntry, path: string): string | undefined {
  if (entry.kind !== "file") return undefined;
  try {
    return decodeUtf8Strict(entry.bytes, path);
  } catch {
    return undefined;
  }
}

function blockIn(text: string | undefined, name: string): string | undefined {
  if (text === undefined) return undefined;
  try {
    return markedBlockOf(text, name);
  } catch {
    return undefined;
  }
}

function holdsMarker(text: string, name: string): boolean {
  const markers = [startBlockMarker(name), endMarker(name)];
  return text.split("\n").some((line) => markers.includes(line.trimEnd()));
}

function unreadableBlock(
  path: string,
  text: string,
  name: string,
): MarkedBlocksMerge | undefined {
  if (!holdsMarker(text, name)) return undefined;
  try {
    markedBlockOf(text, name);
    return undefined;
  } catch (error) {
    const problem = String(Reflect.get(Object(error), "message")).split(
      " Repair:",
    )[0];
    return {
      outcome: "conflict",
      reason: `${path}: ${problem} Repair: in ${path}, keep one ${startBlockMarker(name)} line and one ${endMarker(name)} line after it, with repository rules outside them; commit that, then run the Template upgrade again.`,
    };
  }
}

function withoutRetiredSourceLine(
  ours: string,
  old: string | undefined,
  next: string,
): string {
  const oldHex =
    old === undefined ? undefined : TEMPLATE_SOURCE_HEX_LINE.exec(old)?.[1];
  if (oldHex === undefined || /^Template source: /m.test(next)) return ours;
  return ours.replace(
    new RegExp(`^Template source: ${oldHex}\\r?\\n`, "m"),
    "",
  );
}

const oldBlockNote =
  "Write this repository's own lines above or below the Marked block. Bootstrap wrote the block, and the Template upgrade rewrites it; a check refuses a hand edit inside it.";

const notesBootstrapOnceWroteAboveBlocks: ReadonlySet<string> = new Set([
  "Write this repository's own rules in this file, above or below the Marked block.\nBootstrap wrote the block, and the Template upgrade rewrites it. Never edit\ninside it: a check refuses a hand edit and tells you to restore the block.",
  oldBlockNote,
  `${oldBlockNote} List any label of this repository's own outside it.`,
  `${oldBlockNote} Who reviews, which review bots run and when to ask them belong outside it.`,
]);

function isRetiredBlockNote(
  paragraph: string,
  old: string,
  next: string,
): boolean {
  const text = paragraph.trim().replaceAll("\r\n", "\n");
  return (
    notesBootstrapOnceWroteAboveBlocks.has(text) &&
    old.includes(text) &&
    !next.includes(text)
  );
}

function withoutRetiredBlockNote(
  ours: string,
  old: string | undefined,
  next: string,
): string {
  if (old === undefined) return ours;
  const parts = ours.split(/((?<=\n)\r?\n(?=[^\r\n]))/);
  const retired = parts.map(
    (part, index) => index % 2 === 0 && isRetiredBlockNote(part, old, next),
  );
  return parts
    .filter((_, index) => !retired[index] && !retired[index - 1])
    .join("");
}

function appended(text: string, block: string): string {
  return `${text.replace(/\n*$/, "")}\n\n${block}\n`;
}

function blocksOf(next: string, names: readonly string[]): NamedBlock[] {
  return names.flatMap((name) => {
    const block = blockIn(next, name);
    return block === undefined ? [] : [{ name, block }];
  });
}

function insertMissingBlock(
  text: string,
  name: string,
  block: string,
  old: string | undefined,
): { readonly text: string; readonly notice: string } {
  if (name === upgradeRoutesBlockName && old !== undefined) {
    const unmarked = UNMARKED_TEMPLATE_UPGRADES_SECTION.exec(old)?.[0];
    if (unmarked !== undefined && text.includes(unmarked)) {
      return {
        text: text.replace(unmarked, () => block),
        notice: `added the missing ${name} block`,
      };
    }
  }
  return {
    text: appended(text, block),
    notice: `added the missing ${name} block after the repository's lines; delete any repository text it repeats`,
  };
}

function rewritten(
  start: string,
  blocks: readonly NamedBlock[],
  old: string | undefined,
): { readonly text: string; readonly notices: readonly string[] } {
  const notices: string[] = [];
  let text = start;
  for (const { name, block } of blocks) {
    const current = blockIn(text, name);
    if (current === undefined) {
      const inserted = insertMissingBlock(text, name, block, old);
      text = inserted.text;
      notices.push(inserted.notice);
    } else if (current !== block) {
      if (current !== blockIn(old, name))
        notices.push(
          `replaced a hand edit inside the ${name} block with the template's text; keep repository lines outside the block`,
        );
      text = replaceMarkedBlock(text, name, block);
    }
  }
  return { text, notices };
}

export async function mergeMarkedBlocks(
  targetFolder: string,
  relativePath: string,
  entries: {
    readonly oldEntry: TreeEntry;
    readonly newEntry: TreeEntry;
    readonly oursEntry: TreeEntry;
  },
): Promise<MarkedBlocksMerge | undefined> {
  const names = templateBlocks.get(relativePath);
  const ours = textOf(entries.oursEntry, relativePath);
  const next = textOf(entries.newEntry, relativePath);
  if (names === undefined || ours === undefined || next === undefined)
    return undefined;
  const blocks = blocksOf(next, names);
  if (blocks.length === 0) return undefined;
  for (const { name } of blocks) {
    const conflict = unreadableBlock(relativePath, ours, name);
    if (conflict !== undefined) return conflict;
  }
  const old = textOf(entries.oldEntry, relativePath);
  const beforeBlocks = blocks.every(
    ({ name }) =>
      blockIn(ours, name) === undefined && blockIn(old, name) === undefined,
  );
  if (
    beforeBlocks &&
    entries.oldEntry.kind !== "absent" &&
    !blockAddedToRepositoryOwnedFile.has(relativePath)
  )
    return undefined;
  const { text, notices } = rewritten(
    withoutRetiredBlockNote(
      withoutRetiredSourceLine(ours, old, next),
      old,
      next,
    ),
    blocks,
    old,
  );
  if (text === ours)
    return { outcome: old === next ? "untouched" : "already-applied" };
  await writeFile(join(targetFolder, relativePath), text);
  const outcome = ours === old ? "take" : "merge";
  return notices.length === 0
    ? { outcome }
    : { outcome, reason: notices.join("; ") };
}
