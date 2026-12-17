import { decodeStrict } from "./strict-text.ts";

// Platform: Bun and TypeScript resolve static relative imports from the file's
// folder, so this mirrors scripts/git-environment.ts while running from both
// generated-repository/scripts/ and scripts/.
const gitLocationVariables = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_PREFIX",
  "GIT_SUPER_PREFIX",
  "GIT_QUARANTINE_PATH",
]);

function gitEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  return {
    ...Object.fromEntries(
      Object.entries(env).filter(([name]) => !gitLocationVariables.has(name)),
    ),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
  };
}

type BranchChanges = {
  readonly mergeBase: string;
  readonly changedPaths: readonly string[];
  readonly git: (...args: readonly string[]) => string;
};

type BranchRequest = {
  readonly root: string;
  readonly base: string;
  readonly head?: string;
  readonly rerun: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
};

const gitMilliseconds = 4_000;
const gitMaxBufferBytes = 16 * 1024 * 1024;

function validateRevision(
  name: "base" | "head",
  value: string,
  rerun: string,
): void {
  if (value === "" || value.startsWith("-") || /[\0\r\n\s]/.test(value))
    throw new Error(
      `Invalid ${name} revision ${JSON.stringify(value)}. Repair: pass a valid Git revision (for example origin/main or HEAD), then run ${rerun} again.`,
    );
}

export function zeroSeparated(text: string): string[] {
  return text.split("\0").filter((path) => path !== "");
}

export function branchGit({
  root,
  base,
  rerun,
  env: rawEnv = process.env,
}: BranchRequest): (...args: readonly string[]) => string {
  const env = gitEnvironment(rawEnv);
  return (...args: readonly string[]): string => {
    const run = Bun.spawnSync(["git", ...args], {
      cwd: root,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: gitMilliseconds,
      maxBuffer: gitMaxBufferBytes,
      killSignal: "SIGKILL",
    });
    if (run.exitedDueToTimeout)
      throw new Error(
        `git ${args[0] ?? ""} did not finish within ${gitMilliseconds} ms. Repair: resolve the Git lock or slow disk, then run ${rerun} again.`,
      );
    if (run.signalCode !== null && run.signalCode !== undefined)
      throw new Error(
        `git ${args[0] ?? ""} stopped on signal ${run.signalCode}. Repair: run ${rerun} again.`,
      );
    if (run.exitCode === 0) {
      const decoded = decodeStrict(run.stdout);
      if (decoded.kind === "not-utf8")
        throw new Error(
          `git ${args.join(" ")} produced bytes that are not valid UTF-8. Repair: rename or fix the non-UTF-8 bytes, then run ${rerun} again.`,
          { cause: decoded.cause },
        );
      return decoded.text;
    }
    if (args[0] === "cat-file")
      throw new Error(
        `Base ${JSON.stringify(base)} is missing. Repair: Push main first: run bun run check, then git push -u origin main; rerun bun run check:pr after the push. Or pass a base with BASE=<commit> ${rerun} (or bun run check:pr).`,
      );
    const stderrDecoded = decodeStrict(run.stderr);
    const stderrText =
      stderrDecoded.kind === "ok"
        ? stderrDecoded.text.trim()
        : "[non-UTF-8 stderr]";
    throw new Error(
      `git ${args.join(" ")} exited ${run.exitCode}: ${stderrText}. Repair: fetch ${base} with full history, then run ${rerun} again.`,
    );
  };
}

export function gitPathList(
  git: (...args: readonly string[]) => string,
  args: readonly string[],
): string[] {
  const separator = args.indexOf("--");
  const options = separator === -1 ? args : args.slice(0, separator);
  let withZero: readonly string[];
  if (options.includes("-z")) {
    withZero = args;
  } else {
    withZero =
      separator === -1
        ? [...args, "-z"]
        : [...args.slice(0, separator), "-z", ...args.slice(separator)];
  }
  return zeroSeparated(git(...withZero));
}

export function changedPathsIn(
  git: (...args: readonly string[]) => string,
): (...range: readonly string[]) => string[] {
  return (...range: readonly string[]): string[] =>
    gitPathList(git, [
      "diff",
      "--ignore-submodules=none",
      "--no-renames",
      "--name-only",
      "--no-relative",
      ...range,
    ]);
}

export function branchChanges(request: BranchRequest): BranchChanges {
  const head = request.head ?? "HEAD";
  validateRevision("base", request.base, request.rerun);
  validateRevision("head", head, request.rerun);
  const git = branchGit(request);
  git("cat-file", "-e", `${request.base}^{commit}`);
  const mergeBase = git("merge-base", request.base, head).trim();
  const changed = changedPathsIn(git);
  return {
    mergeBase,
    changedPaths: [
      ...new Set([
        ...changed(mergeBase, head),
        ...changed("--cached", mergeBase),
        ...changed(mergeBase),
      ]),
    ],
    git,
  };
}
