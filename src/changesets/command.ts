import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import {
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import type { PathBoundary } from "../shared/programs.ts";
import {
  actionRepair,
  addRepair,
  defaultChangesetsBase,
  executeChangesetsGate,
  stationMissingRepair,
} from "./changesets.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.changesets.gate";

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
          summary: `Git ref the branch is compared with (default ${defaultChangesetsBase}).`,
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
          "git diff since the merge base names no gated path, or names a .changeset/*.md file that @changesets/read reads.",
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
          "git diff since the merge base names a gated path and no .changeset/*.md file that @changesets/read reads.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_CHANGESET_ACTION_MISSING",
        trigger:
          "A changeset the branch adds declares a major release and has no line after its first that starts with Action: .",
        guidance: {
          next: {
            kind: "instruction",
            text: "Add a line after the summary of the named changeset that starts with Action: and tells the reader what to do, then run changesets gate again.",
          },
        },
        repairAction: actionRepair,
        independentObservable:
          "@changesets/read returns a major release for a changeset the branch adds, and no line of its summary after the first matches ^Action: \\S.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_CHANGESET_UNREADABLE",
        trigger:
          "A changeset file under .changeset cannot be parsed by the changesets reader.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Fix the front matter of the named changeset, or delete it, then run changesets gate again.",
          },
        },
        repairAction:
          "Fix the front matter of the named changeset, or delete it, then run changesets gate again.",
        independentObservable:
          "@changesets/read throws while reading .changeset.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_CHANGESETS_GIT_FAILED",
        trigger:
          "The root is not a repository, git could not find the merge base, or git could not list the changed paths in full.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Run git fetch for the base ref (unshallow a shallow clone), or pass --root a git checkout, then run changesets gate again.",
          },
        },
        repairAction:
          "Run git fetch for the base ref (unshallow a shallow clone), or pass --root a git checkout, then run changesets gate again.",
        independentObservable: "A git command the gate runs exited non-zero.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_CHANGESETS_SCRATCH_FAILED",
        trigger:
          "The gate could not make or fill its scratch folder in the temporary directory.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Free space in the temporary folder, or point TMPDIR at a writable folder, then run changesets gate again.",
          },
        },
        repairAction:
          "Free space in the temporary folder, or point TMPDIR at a writable folder, then run changesets gate again.",
        independentObservable:
          "mkdtemp, mkdir or copyFile under the temporary directory threw.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_PROGRAM_MISSING",
        trigger: "git or env is not on PATH.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Install the missing program (git or env) so it is on PATH, then run changesets gate again.",
          },
        },
        repairAction: stationMissingRepair,
        independentObservable:
          "Bun.which('git') or Bun.which('env') returns null.",
      }),
    ],
    run: async (input, context) => {
      const outcome = await executeChangesetsGate(
        context.programs,
        parsePath,
        input,
      );
      if (!outcome.ok)
        return context.result(
          { commandIdentity: identity, causeCode: outcome.causeCode },
          { message: outcome.message, data: null, effects: noChange },
        );
      return context.result(
        { commandIdentity: identity, causeCode: succeeded },
        { message: outcome.message, data: outcome.data, effects: noChange },
      );
    },
  });
}
