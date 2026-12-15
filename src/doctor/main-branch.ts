import { decodeUtf8Strict } from "../shared/cli-error.ts";
import { formatCommandPath } from "../shared/command-path.ts";
import type { GitRead } from "./push.ts";

export type MainBranchCheck = {
  readonly status: "ok" | "WARN";
  readonly check: "main";
  readonly detail: string;
};

const localMain = "refs/heads/main";
const fetchedMain = "refs/remotes/origin/main";
const refsCommand = `for-each-ref ${localMain} ${fetchedMain}`;
const countCommand = `rev-list --left-right --count ${localMain}...${fetchedMain}`;
const noPair = "no local main and origin/main pair to compare.";
const notRepository =
  /fatal: (?:not a git repository|gitfile does not point to a valid repository)/;

type GitReader = (root: string, args: readonly string[]) => GitRead;

type Read =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly result: MainBranchCheck };

function ok(detail: string): MainBranchCheck {
  return { status: "ok", check: "main", detail };
}

function warn(detail: string): MainBranchCheck {
  return { status: "WARN", check: "main", detail };
}

function firstLine(value: string): string {
  return value.trim().split("\n")[0]?.trim() ?? "";
}

function commits(count: number): string {
  return count === 1 ? "1 commit" : `${String(count)} commits`;
}

function readGit(root: string, command: string, gitRead: GitReader): Read {
  const rerun = `git -C ${formatCommandPath(root)} ${command}`;
  const read = gitRead(root, command.split(" "));
  if (!read.launched)
    return {
      ok: false,
      result: warn(
        `git could not start (${firstLine(read.reason)}). Repair: install git or add it to PATH.`,
      ),
    };
  if (read.result.timedOut)
    return {
      ok: false,
      result: warn(
        `git ${command} timed out. Repair: run ${rerun} to see why it hung.`,
      ),
    };
  const stderr = new TextDecoder("utf-8").decode(read.result.stderr);
  if (read.result.exitCode !== 0 && notRepository.test(stderr))
    return { ok: false, result: ok(noPair) };
  if (read.result.exitCode !== 0) {
    const reason = firstLine(stderr);
    const exited = `git ${command} exited ${String(read.result.exitCode)}`;
    return {
      ok: false,
      result: warn(
        `${reason === "" ? exited : `${exited} (${reason})`}. Repair: run ${rerun} to see why.`,
      ),
    };
  }
  try {
    return {
      ok: true,
      text: decodeUtf8Strict(read.result.stdout, `git ${command} output`),
    };
  } catch (error) {
    return {
      ok: false,
      result: warn(
        `${firstLine(error instanceof Error ? error.message : String(error))}. Repair: run ${rerun} to see why.`,
      ),
    };
  }
}

function mainCheckout(root: string, gitRead: GitReader): string | undefined {
  const read = readGit(root, "worktree list --porcelain", gitRead);
  if (!read.ok) return undefined;
  const checkout = read.text
    .split("\n\n")
    .map((block) => block.split("\n"))
    .find((lines) => lines.includes(`branch ${localMain}`))?.[0];
  return checkout?.startsWith("worktree ")
    ? checkout.slice("worktree ".length)
    : undefined;
}

function fastForward(root: string, gitRead: GitReader): string {
  const checkout = mainCheckout(root, gitRead);
  return checkout === undefined
    ? `git -C ${formatCommandPath(root)} fetch . origin/main:main`
    : `git -C ${formatCommandPath(checkout)} merge --ff-only origin/main`;
}

export function mainBranchCheck(
  root: string,
  gitRead: (root: string, args: readonly string[]) => GitRead,
): MainBranchCheck {
  const refs = readGit(root, refsCommand, gitRead);
  if (!refs.ok) return refs.result;
  const listed = refs.text.split("\n").map((line) => line.split("\t")[1]);
  if (!listed.includes(localMain) || !listed.includes(fetchedMain))
    return ok(noPair);
  const counted = readGit(root, countCommand, gitRead);
  if (!counted.ok) return counted.result;
  const counts = /^(\d+)\t(\d+)\n?$/.exec(counted.text);
  if (counts === null)
    return warn(
      `git ${countCommand} printed ${JSON.stringify(counted.text)}, not two counts. Repair: run git -C ${formatCommandPath(root)} ${countCommand} to see why.`,
    );
  const ahead = Number(counts[1]);
  const behind = Number(counts[2]);
  if (behind === 0)
    return ok("local main is not behind origin/main as last fetched.");
  const lag = `local main is ${commits(behind)} behind origin/main as last fetched`;
  if (ahead > 0)
    return warn(
      `${lag} and has ${commits(ahead)} origin/main lacks, so it cannot fast-forward. Repair: git -C ${formatCommandPath(root)} log --oneline origin/main..main lists them; move them to another branch, then run bun run doctor again.`,
    );
  return warn(`${lag}. Repair: ${fastForward(root, gitRead)}`);
}
