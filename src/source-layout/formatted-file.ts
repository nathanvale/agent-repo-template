import {
  applyRenames,
  type MoveChangedLine,
  type RefusedBlock,
  withoutImportLines,
} from "./changes.ts";

export type FileRevision =
  | { readonly kind: "merge-base"; readonly commit: string }
  | { readonly kind: "working-tree" };

export type FileContent =
  | { readonly kind: "found"; readonly text: string }
  | { readonly kind: "missing"; readonly cause: string };

export type ContentReader = (
  root: string,
  revision: FileRevision,
  path: string,
) => Promise<FileContent>;

export type FormatOutcome =
  | { readonly kind: "formatted"; readonly text: string }
  | { readonly kind: "failed"; readonly cause: string };

export type FormatRunner = (
  root: string,
  path: string,
  text: string,
) => Promise<FormatOutcome>;

export interface FileRefusal {
  readonly file: string;
  readonly cause: string;
}

export interface FileFindings {
  readonly findings: readonly MoveChangedLine[];
  readonly fileRefusals: readonly FileRefusal[];
}

export interface FileJudgeContext {
  readonly root: string;
  readonly mergeBase: string;
  readonly renames: ReadonlyMap<string, string>;
  readonly readContent: ContentReader;
  readonly format: FormatRunner;
}

type FileVerdict =
  | { readonly kind: "same" }
  | { readonly kind: "differs" }
  | { readonly kind: "unjudged"; readonly cause: string };

async function formattedText(
  context: FileJudgeContext,
  file: string,
  content: FileContent,
): Promise<FormatOutcome> {
  if (content.kind === "missing") {
    return { kind: "failed", cause: content.cause };
  }
  return await context.format(context.root, file, content.text);
}

async function judgeFile(
  context: FileJudgeContext,
  file: string,
  baseFile: string,
): Promise<FileVerdict> {
  const base = await context.readContent(
    context.root,
    { kind: "merge-base", commit: context.mergeBase },
    baseFile,
  );
  const head = await context.readContent(
    context.root,
    { kind: "working-tree" },
    file,
  );
  const renamedBase = await formattedText(
    context,
    file,
    base.kind === "found"
      ? { kind: "found", text: applyRenames(base.text, context.renames) }
      : base,
  );
  if (renamedBase.kind === "failed") {
    return { kind: "unjudged", cause: renamedBase.cause };
  }
  const formattedHead = await formattedText(context, file, head);
  if (formattedHead.kind === "failed") {
    return { kind: "unjudged", cause: formattedHead.cause };
  }
  return withoutImportLines(renamedBase.text) ===
    withoutImportLines(formattedHead.text)
    ? { kind: "same" }
    : { kind: "differs" };
}

function blocksByFile(
  blocks: readonly RefusedBlock[],
): ReadonlyMap<string, readonly RefusedBlock[]> {
  const grouped = new Map<string, RefusedBlock[]>();
  for (const block of blocks) {
    const group = grouped.get(block.file);
    if (group === undefined) grouped.set(block.file, [block]);
    else group.push(block);
  }
  return grouped;
}

async function fileVerdict(
  context: FileJudgeContext,
  file: string,
  blocks: readonly RefusedBlock[],
): Promise<FileVerdict> {
  const first = blocks[0];
  if (
    first === undefined ||
    blocks.some((block) => block.kind !== "renamed-path")
  ) {
    return { kind: "differs" };
  }
  return await judgeFile(context, file, first.baseFile);
}

export async function judgeRefusedFiles(
  blocks: readonly RefusedBlock[],
  context: FileJudgeContext,
): Promise<FileFindings> {
  const findings: MoveChangedLine[] = [];
  const fileRefusals: FileRefusal[] = [];
  for (const [file, fileBlocks] of blocksByFile(blocks)) {
    const verdict = await fileVerdict(context, file, fileBlocks);
    switch (verdict.kind) {
      case "same":
        break;
      case "unjudged":
        fileRefusals.push({ file, cause: verdict.cause });
        findings.push(...fileBlocks.flatMap((block) => block.lines));
        break;
      case "differs":
        findings.push(...fileBlocks.flatMap((block) => block.lines));
        break;
      default: {
        const unhandled: never = verdict;
        throw new Error(`Unhandled file verdict: ${String(unhandled)}`);
      }
    }
  }
  return { findings, fileRefusals };
}
