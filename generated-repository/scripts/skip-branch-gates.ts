import { type BranchBase, resolveBranchBase } from "./branch-base.ts";
import type { Env } from "./fallow-process.ts";
import { refusalDocsUrl, refusalLine, runEntry } from "./refusal-entry.ts";

const check = "check:skip-branch-gates";
const docs = refusalDocsUrl({ page: "entry-refusal" });
const skippedGates =
  "(changesets, recorded health sizes, names against the base, commit labels and template-owned paths)";

function formatSkipNotice(
  resolved: Extract<BranchBase, { readonly kind: "nothing-to-compare" }>,
): string {
  return `Notice: incomplete: branch gates skipped ${skippedGates} because ${resolved.reason}. To run them, ${resolved.repair}; bun run check:pr runs them and refuses without a base.`;
}

export function skipBranchGatesNotice(
  root: string,
  env: Env,
): string | undefined {
  if (env.BRANCH_GATES === "required") return undefined;
  const resolved = resolveBranchBase(root, env);
  return resolved.kind === "nothing-to-compare"
    ? formatSkipNotice(resolved)
    : undefined;
}

function runBranchGates(root: string, env: Env): number {
  const run = Bun.spawnSync([process.execPath, "run", "check:branch"], {
    cwd: root,
    env: { ...env },
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  if (run.signalCode !== null && run.signalCode !== undefined) return 1;
  return run.exitCode;
}

const localBaseLabels = {
  "local-main": "the local main merge base",
  "first-commit": "the first commit",
} as const;

function runAgainstBase(
  root: string,
  env: Env,
  resolved: Extract<BranchBase, { kind: "base" }>,
  writeStderr: (text: string) => void,
): number {
  if (resolved.source !== "local-main" && resolved.source !== "first-commit")
    return runBranchGates(root, env);
  const exitCode = runBranchGates(root, { ...env, BASE: resolved.base });
  if (exitCode !== 0)
    writeStderr(
      `check:branch: a branch gate refused against ${localBaseLabels[resolved.source]} ${resolved.base}, because origin/main is missing.\n`,
    );
  return exitCode;
}

export function runSkipBranchGates(
  args: readonly string[],
  root: string,
  env: Env = process.env,
  writeStderr: (text: string) => void = (text) => process.stderr.write(text),
): number {
  if (args.includes("--notice")) {
    const notice = skipBranchGatesNotice(root, env);
    if (notice !== undefined) writeStderr(`${notice}\n`);
    return 0;
  }
  if (env.BRANCH_GATES === "required") {
    if (env.BASE !== undefined && env.BASE !== "") {
      const resolved = resolveBranchBase(root, env);
      if (resolved.kind === "refused") {
        writeStderr(
          `${refusalLine({ cause: resolved.cause, repair: resolved.repair, docs })}\n`,
        );
        return 1;
      }
    }
    return runBranchGates(root, env);
  }
  const resolved = resolveBranchBase(root, env);
  switch (resolved.kind) {
    case "base":
      return runAgainstBase(root, env, resolved, writeStderr);
    case "nothing-to-compare":
      return 0;
    case "refused":
      writeStderr(
        `${refusalLine({ cause: resolved.cause, repair: resolved.repair, docs })}\n`,
      );
      return 1;
    default: {
      const unhandled: never = resolved;
      return unhandled;
    }
  }
}

if (import.meta.main)
  await runEntry(
    {
      check,
      repair:
        "pass a valid base with BASE=<commit> or push main with git push -u origin main, then run bun run check again from the repository root.",
      docs,
    },
    () => runSkipBranchGates(process.argv.slice(2), process.cwd(), process.env),
  );
