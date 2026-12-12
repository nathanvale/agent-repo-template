import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { branchChanges } from "./branch-changes.ts";

type OwnedEntries = ReadonlyMap<string, string>;

type OwnedRead =
  | { readonly kind: "read"; readonly entries: OwnedEntries }
  | { readonly kind: "missing" };

type OwnedEdit = {
  readonly path: string;
  readonly reason: "hand edit" | "beside the upgrade";
};

const surfaceFile = "public-surface.json";
const stampFile = ".template.json";
const stampFiles: readonly string[] = [stampFile, ".cli-design-template.json"];
const ownedField = "templateOwnedPaths";
const hatchPattern = /^Template-owned edit: \S/;
const hatchForm = "Template-owned edit: <reason>";

function ownedEntries(text: string | undefined): OwnedRead {
  if (text === undefined) return { kind: "missing" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: "missing" };
  }
  const field: unknown = Reflect.get(Object(parsed), ownedField);
  if (typeof field !== "object" || field === null || Array.isArray(field))
    return { kind: "missing" };
  const entries = new Map<string, string>();
  for (const [path, entry] of Object.entries(field))
    if (typeof entry === "string") entries.set(path, entry);
  return { kind: "read", entries };
}

function gitBlobId(bytes: Uint8Array): string {
  return createHash("sha1")
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest("hex")
    .slice(0, 12);
}

function workingEntry(root: string, path: string): string | undefined {
  const full = join(root, path);
  const stats = lstatSync(full, { throwIfNoEntry: false });
  if (stats === undefined) return undefined;
  if (stats.isSymbolicLink())
    return `120000 ${gitBlobId(new TextEncoder().encode(readlinkSync(full)))}`;
  const mode = (stats.mode & 0o100) === 0 ? "100644" : "100755";
  return `${mode} ${gitBlobId(readFileSync(full))}`;
}

function workingText(root: string, path: string): string | undefined {
  return lstatSync(join(root, path), { throwIfNoEntry: false }) === undefined
    ? undefined
    : readFileSync(join(root, path), "utf8");
}

function revisionOf(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return Reflect.get(Object(JSON.parse(text)), "templateRevision");
  } catch {
    return undefined;
  }
}

function shown(
  git: (...args: readonly string[]) => string,
  tree: string,
  path: string,
): string | undefined {
  try {
    return git("show", `${tree}:${path}`);
  } catch {
    return undefined;
  }
}

function judgeOwnedEdits(input: {
  readonly changedPaths: readonly string[];
  readonly base: OwnedEntries;
  readonly head: OwnedEntries;
  readonly upgraded: boolean;
  readonly entryAtHead: (path: string) => string | undefined;
}): OwnedEdit[] {
  return input.changedPaths.flatMap((path): OwnedEdit[] => {
    const recorded = input.head.get(path);
    if (recorded === undefined && !input.base.has(path)) return [];
    const rendered =
      input.upgraded &&
      recorded !== input.base.get(path) &&
      input.entryAtHead(path) === recorded;
    if (rendered) return [];
    return [
      {
        path,
        reason:
          input.upgraded && recorded !== input.base.get(path)
            ? "beside the upgrade"
            : "hand edit",
      },
    ];
  });
}

function hatchTaken(root: string, changedPaths: readonly string[]): boolean {
  return changedPaths
    .filter((path) => /^\.changeset\/.+\.md$/.test(path))
    .some((path) => {
      let text: string;
      try {
        text = readFileSync(join(root, path), "utf8");
      } catch {
        return false;
      }
      return text.split("\n").some((line) => hatchPattern.test(line.trim()));
    });
}

function editLine(edit: OwnedEdit): string {
  return edit.reason === "hand edit"
    ? `${edit.path} is template-owned and this branch changes, renames or deletes it by hand.`
    : `${edit.path} is template-owned and this branch changes it to something other than what the template renders at its new ${stampFile} templateRevision.`;
}

function editRepair(
  edits: readonly OwnedEdit[],
  base: string,
  newRevision: unknown,
): string {
  const repairs: string[] = [];
  if (edits.some((edit) => edit.reason === "hand edit"))
    repairs.push(
      `make the fix upstream in the template (file a template issue or handoff) and take it with the next Template upgrade, and restore each file changed by hand with git checkout ${base} -- <path>.`,
    );
  if (edits.some((edit) => edit.reason === "beside the upgrade"))
    repairs.push(
      `take the content the template renders for each file changed beside the upgrade: from the template checkout, rerun bun run upgrade apply --repository <this repository> --to ${String(newRevision)} and keep its copy of that file (in a conflict, take the template's side), never git checkout ${base}, which restores the copy from before the upgrade.`,
    );
  return repairs.join(" Then ");
}

if (import.meta.main) {
  const root = process.cwd();
  const base = process.env.BASE ?? "origin/main";
  const rerun = "bun run check:template-owned-paths";
  const head = ownedEntries(workingText(root, surfaceFile));
  if (head.kind === "missing") {
    process.stderr.write(
      `${surfaceFile} records no ${ownedField}, so this check cannot tell which files the template owns; it never reads that as "no template-owned files". Repair: run the Template upgrade, which records them, then run ${rerun} again.\n`,
    );
    process.exitCode = 1;
  } else {
    const { mergeBase, changedPaths, git } = branchChanges({
      root,
      base,
      rerun,
    });
    const baseOwned = ownedEntries(shown(git, mergeBase, surfaceFile));
    const [newRevision] = stampFiles.flatMap((file) => {
      const revision = revisionOf(workingText(root, file));
      return revision !== undefined &&
        revision !== revisionOf(shown(git, mergeBase, file))
        ? [revision]
        : [];
    });
    const edits = judgeOwnedEdits({
      changedPaths,
      base: baseOwned.kind === "read" ? baseOwned.entries : new Map(),
      head: head.entries,
      upgraded: newRevision !== undefined,
      entryAtHead: (path) => workingEntry(root, path),
    });
    if (edits.length > 0 && !hatchTaken(root, changedPaths)) {
      process.stderr.write(
        `${edits.map(editLine).join("\n")}\nRepair: ${editRepair(edits, base, newRevision)} If the edit cannot wait, add a line "${hatchForm}" to this pull request's changeset (bun run --bun changeset add). Then run ${rerun} again.\n`,
      );
      process.exitCode = 1;
    }
  }
}
