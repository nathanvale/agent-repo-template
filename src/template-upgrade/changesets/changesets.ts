import { parseChangesetFile } from "@changesets/parse";
import {
  ACTION_LINE,
  compareChangesetEntries,
  type TemplateChangesetEntry,
} from "../../shared/changesets.ts";
import { CliError, decodeUtf8Strict } from "../../shared/cli-error.ts";
import {
  fileModeOf,
  nameText,
  parseGitTreeEntries,
} from "../../shared/git-identities.ts";
import { CHANGESET_FOLDER } from "../../shared/recipe.ts";
import { type ProcessEnvMap, runGitCommand } from "../git.ts";

const CHANGESET_PREFIX = `${CHANGESET_FOLDER}/`;
const LEGACY_NOTES_FOLDER = "change-notes";
const LEGACY_NOTES_PREFIX = `${LEGACY_NOTES_FOLDER}/`;

export function listTreeAt(
  repositoryRoot: string,
  commit: string,
  folder: string,
  env: ProcessEnvMap,
): Map<string, string> {
  const result = runGitCommand(
    repositoryRoot,
    ["ls-tree", "-r", "-z", "--full-tree", commit, "--", folder],
    { env },
  );
  if (result.timedOut || result.exitCode !== 0) {
    const detail = new TextDecoder("utf-8").decode(result.stderr).trim();
    throw new CliError(
      "changesets_unreadable",
      `cannot list ${folder}/ at commit ${commit.slice(0, 7)}${detail === "" ? "" : `: ${detail}`}`,
      `verify commit ${commit.slice(0, 7)} exists in ${repositoryRoot}, then rerun`,
      1,
      false,
    );
  }
  return parseGitTreeEntries(Buffer.from(result.stdout));
}

function isCandidateChangesetFile(rawFile: string): boolean {
  if (!rawFile.endsWith(".md")) {
    return false;
  }
  if (rawFile.startsWith("pre/")) {
    const nested = rawFile.slice("pre/".length);
    return nested !== "" && !nested.includes("/") && nested !== "README.md";
  }
  return !rawFile.includes("/") && rawFile !== "README.md";
}

function decodeChangesetFilename(rawFile: string): string {
  const rawBytes = Buffer.from(rawFile, "latin1");
  const file = nameText(rawBytes);
  if (file === undefined) {
    throw new CliError(
      "changeset_invalid",
      `${CHANGESET_PREFIX} (raw filename bytes ${rawBytes.toString("hex")}): changeset filename is not valid UTF-8 text`,
      `rename the changeset under ${CHANGESET_FOLDER}/ to valid UTF-8, then rerun`,
      1,
      false,
    );
  }
  return file;
}

interface ListedChangeset {
  readonly path: string;
  readonly blobId: string;
}

function listedChangeset(path: string, meta: string): ListedChangeset {
  const [mode = "", type = "", blobId = ""] = meta.split(" ");
  if (fileModeOf(mode) === undefined || type !== "blob" || blobId === "") {
    throw new CliError(
      "changeset_invalid",
      `${path}: changeset is not a plain file (git entry "${meta}")`,
      `replace ${path} with a regular UTF-8 Markdown file, then rerun`,
      1,
      false,
    );
  }
  return { path, blobId };
}

function unreadableChangeset(repositoryRoot: string, path: string): CliError {
  return new CliError(
    "changesets_unreadable",
    `cannot read changeset blob for ${path}`,
    `verify git objects in ${repositoryRoot}, then rerun`,
    1,
    false,
  );
}

function readChangesetBlobs(
  repositoryRoot: string,
  listed: readonly ListedChangeset[],
  env: ProcessEnvMap,
): readonly AddedChangeset[] {
  const [first] = listed;
  if (first === undefined) return [];
  const batch = runGitCommand(repositoryRoot, ["cat-file", "--batch"], {
    env,
    stdin: listed.map(({ blobId }) => `${blobId}\n`).join(""),
  });
  const output = Buffer.from(batch.stdout);
  let offset = 0;
  const read = listed.map(({ path, blobId }) => {
    const headerEnd = output.indexOf("\n", offset);
    const [id, type, size = ""] = output
      .subarray(offset, Math.max(offset, headerEnd))
      .toString("latin1")
      .split(" ");
    const start = headerEnd + 1;
    const end = start + Number(size);
    // Platform: git ends each batch body with a newline that is not the file's.
    if (
      id !== blobId ||
      type !== "blob" ||
      !/^\d+$/.test(size) ||
      output[end] !== 10
    ) {
      throw unreadableChangeset(repositoryRoot, path);
    }
    offset = end + 1;
    return { path, text: decodeUtf8Strict(output.subarray(start, end), path) };
  });
  if (batch.timedOut || batch.exitCode !== 0 || offset !== output.length) {
    throw unreadableChangeset(repositoryRoot, first.path);
  }
  return read;
}

function levelOf(
  releases: readonly { readonly type: string }[],
): TemplateChangesetEntry["level"] {
  if (releases.some((release) => release.type === "major")) return "major";
  if (releases.some((release) => release.type === "minor")) return "minor";
  if (releases.some((release) => release.type === "patch")) return "patch";
  return "none";
}

function actionOf(summary: string): string | null {
  const lines = summary.replace(/\r\n/g, "\n").split("\n").slice(1);
  const matched = lines.find((line) => ACTION_LINE.test(line));
  return matched === undefined ? null : matched.slice("Action: ".length).trim();
}

function isBumpLevel(type: string): boolean {
  return type === "major" || type === "minor" || type === "patch";
}

function parseChangesetFrontmatter(
  raw: string,
  path: string,
): ReturnType<typeof parseChangesetFile> {
  try {
    return parseChangesetFile(raw);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CliError(
      "changeset_invalid",
      `${path}: ${reason}`,
      `fix ${path} so it has valid Changesets frontmatter, then rerun`,
      1,
      false,
      { cause: error },
    );
  }
}

function changesetPackageLevel(
  raw: string,
  path: string,
  packageName: string,
): boolean {
  const parsed = parseChangesetFrontmatter(raw, path);
  return parsed.releases.some(
    (release) => release.name === packageName && isBumpLevel(release.type),
  );
}

function parseEntry({ path, text }: AddedChangeset): TemplateChangesetEntry {
  const parsed = parseChangesetFrontmatter(text, path);
  return Object.freeze({
    file: path.slice(CHANGESET_PREFIX.length),
    level: levelOf(parsed.releases),
    summary: parsed.summary,
    action: actionOf(parsed.summary),
  });
}

function collectLegacyJsonStems(
  entries: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const stems = new Set<string>();
  for (const rawPath of entries.keys()) {
    if (!rawPath.startsWith(LEGACY_NOTES_PREFIX)) {
      continue;
    }
    const rawFile = rawPath.slice(LEGACY_NOTES_PREFIX.length);
    if (!rawFile.includes("/") && rawFile.endsWith(".json")) {
      stems.add(rawFile.slice(0, -".json".length));
    }
  }
  return stems;
}

export function collectAddedEntries(options: {
  readonly repositoryRoot: string;
  readonly baseChangesets: ReadonlyMap<string, string>;
  readonly targetChangesets: ReadonlyMap<string, string>;
  readonly baseLegacyStems: ReadonlySet<string>;
  readonly env: ProcessEnvMap;
}): readonly TemplateChangesetEntry[] {
  const listed: ListedChangeset[] = [];
  for (const [rawPath, meta] of options.targetChangesets) {
    if (
      !rawPath.startsWith(CHANGESET_PREFIX) ||
      options.baseChangesets.has(rawPath)
    ) {
      continue;
    }
    const rawFile = rawPath.slice(CHANGESET_PREFIX.length);
    if (!isCandidateChangesetFile(rawFile)) {
      continue;
    }
    if (
      !rawFile.includes("/") &&
      options.baseLegacyStems.has(rawFile.slice(0, -".md".length))
    ) {
      continue;
    }
    listed.push(
      listedChangeset(
        `${CHANGESET_PREFIX}${decodeChangesetFilename(rawFile)}`,
        meta,
      ),
    );
  }
  const entries = readChangesetBlobs(
    options.repositoryRoot,
    listed,
    options.env,
  ).map(parseEntry);
  entries.sort(compareChangesetEntries);
  return Object.freeze(entries);
}

export function readTemplateUpgradeChangesets(
  templateRoot: string,
  baseCommit: string,
  targetCommit: string,
  env: ProcessEnvMap = process.env,
): readonly TemplateChangesetEntry[] {
  if (baseCommit === targetCommit) {
    return Object.freeze([]);
  }
  const targetChangesets = listTreeAt(
    templateRoot,
    targetCommit,
    CHANGESET_FOLDER,
    env,
  );
  if (targetChangesets.size === 0) {
    const targetLegacy = listTreeAt(
      templateRoot,
      targetCommit,
      LEGACY_NOTES_FOLDER,
      env,
    );
    if (collectLegacyJsonStems(targetLegacy).size > 0) {
      const target7 = targetCommit.slice(0, 7);
      throw new CliError(
        "changeset_predates_switchover",
        `target commit ${target7} predates the Changesets switchover`,
        `target predates the Changesets switchover; run upgrade from a template checkout at ${target7}`,
        1,
        false,
      );
    }
    return Object.freeze([]);
  }
  const baseChangesets = listTreeAt(
    templateRoot,
    baseCommit,
    CHANGESET_FOLDER,
    env,
  );
  const baseLegacy = listTreeAt(
    templateRoot,
    baseCommit,
    LEGACY_NOTES_FOLDER,
    env,
  );
  return collectAddedEntries({
    repositoryRoot: templateRoot,
    baseChangesets,
    targetChangesets,
    baseLegacyStems: collectLegacyJsonStems(baseLegacy),
    env,
  });
}

export interface AddedChangeset {
  readonly path: string;
  readonly text: string;
}

export function addedChangesetsNamePackages(
  added: readonly AddedChangeset[],
  packageNames: readonly string[],
): boolean {
  if (packageNames.length === 0) return added.length > 0;
  return packageNames.every((packageName) =>
    added.some((changeset) =>
      changesetPackageLevel(changeset.text, changeset.path, packageName),
    ),
  );
}

export function repositoryAddedChangesets(
  repositoryRoot: string,
  fromCommit: string,
  toCommit: string,
  env: ProcessEnvMap = process.env,
): readonly AddedChangeset[] {
  const targetChangesets = listTreeAt(
    repositoryRoot,
    toCommit,
    CHANGESET_FOLDER,
    env,
  );
  if (targetChangesets.size === 0) {
    return [];
  }
  const baseChangesets = listTreeAt(
    repositoryRoot,
    fromCommit,
    CHANGESET_FOLDER,
    env,
  );
  const listed: ListedChangeset[] = [];
  for (const [rawPath, meta] of targetChangesets) {
    if (!rawPath.startsWith(CHANGESET_PREFIX) || baseChangesets.has(rawPath)) {
      continue;
    }
    const rawFile = rawPath.slice(CHANGESET_PREFIX.length);
    if (!isCandidateChangesetFile(rawFile)) {
      continue;
    }
    listed.push(
      listedChangeset(
        `${CHANGESET_PREFIX}${decodeChangesetFilename(rawFile)}`,
        meta,
      ),
    );
  }
  return readChangesetBlobs(repositoryRoot, listed, env);
}
