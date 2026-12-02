import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ParsedPath, ProgramsCapability } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { repositoryLocation } from "../../scripts/process-runner.ts";
import { cliCauses } from "../causes.ts";
import { noChange, readOnlyDefaults, rootOption } from "../command-words.ts";
import type { PathBoundary, ProgramRun } from "../programs.ts";
import { checkoutRoot, runProgram } from "../programs.ts";
import { isChangesetPath, isGatedTemplatePath, nulSeparated } from "./rules.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.changesets.gate";
const gitMilliseconds = 60_000;
const defaultBase = "origin/main";
const missingRepair = "Install git so it is on PATH.";
const fetchRepair = (base: string) =>
  `run git fetch for ${base} (unshallow a shallow clone), then run changesets gate again.`;
const addRepair =
  "run bun run --bun changeset add, then git add .changeset. For a change with no consumer effect, run bun run --bun changeset add --empty instead.";

type Changes =
  | { readonly ok: true; readonly paths: readonly string[] }
  | {
      readonly ok: false;
      readonly detail: string;
      readonly repair?: string;
    };

async function changedPaths(
  git: (args: readonly string[]) => Promise<ProgramRun>,
  base: string,
): Promise<Changes> {
  const mergeBase = await git(["merge-base", base, "HEAD"]);
  if (!mergeBase.ok) return mergeBase;
  const since = mergeBase.stdout.trim();
  const diff = [
    "diff",
    "--ignore-submodules=none",
    "--no-renames",
    "-z",
    "--name-only",
    "--no-relative",
  ];
  const paths = new Set<string>();
  for (const range of [[since, "HEAD"], ["--cached", since], [since]]) {
    const listed = await git([...diff, ...range]);
    if (!listed.ok) return listed;
    for (const path of nulSeparated(listed.stdout)) paths.add(path);
  }
  const untracked = await git([
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
    "--full-name",
    "--",
    ":(top).changeset",
  ]);
  if (!untracked.ok) return untracked;
  for (const path of nulSeparated(untracked.stdout)) paths.add(path);
  return { ok: true, paths: [...paths] };
}

function missingProgram(): { git: string; env: string } | string {
  const git = Bun.which("git");
  if (git === null) return "git";
  const env = Bun.which("env");
  return env === null ? "env" : { git, env };
}

function gitRunner(
  programs: ProgramsCapability,
  env: ParsedPath,
  git: string,
  root: string,
): (args: readonly string[]) => Promise<ProgramRun> {
  const unset = repositoryLocation.flatMap((name) => ["-u", name]);
  return (args) =>
    runProgram(
      programs,
      env,
      [...unset, git, "-C", root, ...args],
      gitMilliseconds,
    );
}

export function changesetsGateCommand(parsePath: PathBoundary) {
  return command({
    identity,
    route: ["changesets", "gate"],
    summary:
      "Refuse a branch that changes a template-owned path (a generated-repository file, the Pin or a Bootstrap source) without adding a changeset.",
    input: {
      arguments: [],
      options: [
        rootOption,
        {
          name: "--base",
          aliases: [],
          summary: `Git ref the branch is compared with (default ${defaultBase}).`,
          required: false,
          repeatable: false,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 256,
            choices: null,
            pattern: null,
          },
        },
      ],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: { programs: true },
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: succeeded,
        trigger:
          "The branch changes no gated path, or it adds a changeset beside its gated changes.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "git diff since the merge base names no gated path, or names a .changeset/*.md file that exists.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_CHANGESET_MISSING",
        trigger:
          "The branch changes a template-owned path and adds no changeset.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Add a changeset (an empty one for a change with no consumer effect), then run changesets gate again.",
          },
        },
        repairAction: addRepair,
        independentObservable:
          "git diff since the merge base names a gated path and no .changeset/*.md file.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_CHANGESETS_GIT_FAILED",
        trigger:
          "git could not find the merge base, or could not list the changed paths in full.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Run git fetch for the base ref (unshallow a shallow clone), then run changesets gate again.",
          },
        },
        repairAction:
          "Run git fetch for the base ref (unshallow a shallow clone), then run changesets gate again.",
        independentObservable: "A git command the gate runs exited non-zero.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_PROGRAM_MISSING",
        trigger: "git or env is not on PATH.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Install git so it is on PATH, then run changesets gate again.",
          },
        },
        repairAction: missingRepair,
        independentObservable:
          "Bun.which('git') or Bun.which('env') returns null.",
      }),
    ],
    run: async (input, context) => {
      const root = resolve(input["--root"] ?? checkoutRoot);
      const base = input["--base"] ?? defaultBase;
      const found = missingProgram();
      if (typeof found === "string")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_PROGRAM_MISSING" },
          {
            message: `${found} is not on PATH. Repair: ${missingRepair}`,
            data: null,
            effects: noChange,
          },
        );
      const changes = await changedPaths(
        gitRunner(context.programs, parsePath(found.env), found.git, root),
        base,
      );
      if (!changes.ok)
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_CHANGESETS_GIT_FAILED",
          },
          {
            message: `${changes.detail}. Repair: ${changes.repair ?? fetchRepair(base)}`,
            data: null,
            effects: noChange,
          },
        );
      const gated = changes.paths.filter(isGatedTemplatePath);
      const changesets = changes.paths.filter(
        (path) => isChangesetPath(path) && existsSync(join(root, path)),
      );
      const [firstGated] = gated;
      if (firstGated !== undefined && changesets.length === 0)
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_CHANGESET_MISSING" },
          {
            message: `This branch changes ${String(gated.length)} gated path(s) (first: ${JSON.stringify(firstGated)}) and adds no changeset. Repair: ${addRepair}`,
            data: null,
            effects: noChange,
          },
        );
      return context.result(
        { commandIdentity: identity, causeCode: succeeded },
        {
          message:
            gated.length === 0
              ? `No gated path changed since ${base}.`
              : `${String(gated.length)} gated path(s) changed with ${String(changesets.length)} changeset(s).`,
          data: { base, gatedPaths: gated.length, changesets },
          effects: noChange,
        },
      );
    },
  });
}
