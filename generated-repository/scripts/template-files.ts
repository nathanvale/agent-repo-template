import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundedGit } from "./bounded-git.ts";
import { gitPathList } from "./branch-changes.ts";
import { isInProcessScopePath } from "./in-process-functions-report.ts";
import { errorCauseOf, parseJsonObject, readRootFile } from "./root-file.ts";
import { decodeStrict } from "./strict-text.ts";

const templateRepository =
  "https://github.com/nathanvale/agent-repo-template.git";
const fetchMilliseconds = 60_000;
const templateMain = "refs/heads/main";

// Interface: the template's own check judges these beside its scope roots,
// because it ships them as source and keeps them with its test helpers.
const shippedHelpers: ReadonlySet<string> = new Set([
  "tests/support/loopback-connect-probe.ts",
  "tests/support/quiet-test-output.ts",
  "tests/support/test-run-folder.ts",
  "tests/support/test-run-report.ts",
]);

// Interface: the template's tests hold each of these to a file its own check
// judges, apart from named import paths and messages.
const comparedCopies: ReadonlySet<string> = new Set([
  "generated-repository/overlay/check-test-counts.ts",
  "generated-repository/overlay/packages/test-support/src/test-run-folder.ts",
  "generated-repository/overlay/packages/test-support/src/test-run.ts",
  "generated-repository/overlay/pointer-skill-pin.ts",
]);

const isShippedHelperPath = (path: string): boolean => shippedHelpers.has(path);

export const isTemplateSourcePath = (path: string): boolean =>
  isInProcessScopePath(path) ||
  shippedHelpers.has(path) ||
  comparedCopies.has(path);

export type TemplateSourceFiles = {
  readonly paths: ReadonlySet<string>;
  readonly note: string;
};

type TemplateFilesRequest = {
  readonly root: string;
  readonly owned: ReadonlyMap<string, string>;
  readonly paths: readonly string[];
  readonly rerun: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly source?: string | undefined;
};

const gitLocationVariable =
  /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|SUPER_PREFIX|QUARANTINE_PATH)$/;

function templateGit(
  folder: string,
  env: Readonly<Record<string, string | undefined>>,
): (...args: readonly string[]) => string {
  const bare = {
    ...Object.fromEntries(
      Object.entries(env).filter(([name]) => !gitLocationVariable.test(name)),
    ),
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
  };
  return (...args) => {
    const run = boundedGit(folder, args, {
      env: bare,
      defaultLimitMilliseconds: fetchMilliseconds,
    });
    if (run.kind !== "exited")
      throw new Error(
        `git ${args[0] ?? ""} did not finish within ${run.limitMilliseconds} ms`,
      );
    if (run.exitCode !== 0) {
      const stderr = decodeStrict(run.stderr);
      throw new Error(
        `git ${args[0] ?? ""} exited ${run.exitCode}: ${stderr.kind === "ok" ? (stderr.text.trim().split("\n", 1)[0] ?? "") : "[stderr is not UTF-8]"}`,
      );
    }
    const decoded = decodeStrict(run.stdout);
    if (decoded.kind === "not-utf8") throw decoded.cause;
    return decoded.text;
  };
}

function testedEntries(
  revision: string,
  source: string,
  env: Readonly<Record<string, string | undefined>>,
): ReadonlySet<string> {
  const folder = mkdtempSync(join(tmpdir(), "template-files-"));
  try {
    const git = templateGit(folder, env);
    git("init", "--quiet", "--bare", ".");
    git(
      "fetch",
      "--quiet",
      "--no-tags",
      "--filter=blob:none",
      source,
      `${templateMain}:${templateMain}`,
    );
    // Platform: GitHub also serves commits of forks and unmerged branches by
    // id, so only the template's own main proves a revision.
    git("merge-base", "--is-ancestor", revision, templateMain);
    const entries = new Set<string>();
    for (const line of gitPathList(git, ["ls-tree", "-r", revision])) {
      const [, mode, id, path] =
        /^(\d{6}) blob ([0-9a-f]{40})\t(.+)$/s.exec(line) ?? [];
      if (path !== undefined && isTemplateSourcePath(path))
        entries.add(`${mode} ${id}`);
    }
    return entries;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function workingFile(
  root: string,
  path: string,
  rerun: string,
): string | undefined {
  const read = readRootFile(root, path, rerun);
  if (read === undefined) return undefined;
  const id = createHash("sha1")
    .update(`blob ${read.bytes.byteLength}\0`)
    .update(read.bytes)
    .digest("hex");
  return `${(read.mode & 0o100) === 0 ? "100644" : "100755"} ${id}`;
}

const changedNote =
  "It is template-owned, but it is not the file the template tests at this repository's templateRevision, so it is judged here: take the template's copy with the next Template upgrade, or test it here.";

const unreadNote = (cause: string): TemplateSourceFiles => ({
  paths: new Set(),
  note: `It is template-owned, but the template could not be asked whether it tests this exact file (${cause}), so it is judged here: run this check again with network access to the template.`,
});

const templateStamps: readonly string[] = [
  ".template.json",
  ".cli-design-template.json",
];

const isGenerated = (root: string): boolean =>
  templateStamps.some((stamp) => existsSync(join(root, stamp)));

export const inScopeOf =
  (root: string) =>
  (path: string): boolean =>
    isInProcessScopePath(path) ||
    (isShippedHelperPath(path) && !isGenerated(root));

function templateRevision(root: string, rerun: string): string | undefined {
  const read = readRootFile(root, ".template.json", rerun);
  const decoded = read === undefined ? undefined : decodeStrict(read.bytes);
  const parsed =
    decoded?.kind === "ok" ? parseJsonObject(decoded.text) : undefined;
  const revision: unknown =
    parsed?.ok === true
      ? Reflect.get(parsed.value, "templateRevision")
      : undefined;
  return typeof revision === "string" ? revision : undefined;
}

export function templateOwnedPaths(
  root: string,
  rerun: string,
): ReadonlyMap<string, string> {
  if (!isGenerated(root)) return new Map();
  const read = readRootFile(root, "public-surface.json", rerun);
  const decoded = read === undefined ? undefined : decodeStrict(read.bytes);
  if (decoded?.kind !== "ok") return new Map();
  const parsed = parseJsonObject(decoded.text);
  const owned: unknown = parsed.ok
    ? Reflect.get(parsed.value, "templateOwnedPaths")
    : undefined;
  if (typeof owned !== "object" || owned === null || Array.isArray(owned))
    return new Map();
  const entries = Object.entries(owned);
  return entries.every(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  )
    ? new Map(entries)
    : new Map();
}

// Interface: templateOwnedPaths holds the mode and the first 12 characters of
// the blob id, and the repository can rewrite it. So a file counts only when
// the template's own main also holds the same mode and full id.
export function templateSourceFiles(
  request: TemplateFilesRequest,
): TemplateSourceFiles {
  const files = new Map<string, string>();
  for (const path of request.paths) {
    const recorded = request.owned.get(path);
    if (recorded === undefined) continue;
    const entry = workingFile(request.root, path, request.rerun);
    if (entry?.slice(0, recorded.length) === recorded && recorded.length === 19)
      files.set(path, entry);
  }
  if (files.size === 0) return { paths: new Set(), note: changedNote };
  const revision = templateRevision(request.root, request.rerun);
  if (revision === undefined || !/^[0-9a-f]{40}$/.test(revision))
    return unreadNote(".template.json has no full templateRevision commit id");
  try {
    const entries = testedEntries(
      revision,
      request.source ?? templateRepository,
      request.env,
    );
    return {
      note: changedNote,
      paths: new Set(
        [...files].flatMap(([path, entry]) =>
          entries.has(entry) ? [path] : [],
        ),
      ),
    };
  } catch (error) {
    return unreadNote(errorCauseOf(error));
  }
}
