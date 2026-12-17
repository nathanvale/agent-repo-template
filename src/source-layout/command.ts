import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import {
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import { resolveCheckoutRoot } from "../shared/programs.ts";
import {
  checkMoveUnchanged,
  checkoutSeams,
  findPathsNaming,
  type GitCommandRunner,
  type MoveUnchangedSeams,
} from "./source-layout.ts";

const succeeded =
  "SUCCESS_UNCHANGED" as const satisfies keyof typeof commonCauses;
const pathsNamingIdentity = "bun-typescript-template.paths.naming";
const moveUnchangedIdentity = "bun-typescript-template.move.unchanged";

const pathsNamingInvalidPathRepair =
  "pass a non-empty repository-relative path, then run bun run paths:naming <path> again.";
const pathsNamingGitRepair =
  "pass a git checkout with --root and a valid path, then run bun run paths:naming <path> again.";
const moveUnchangedGitRepair =
  "fetch the base revision so git merge-base succeeds, then run bun run move:unchanged <base> again.";
const moveUnchangedFoldRepair =
  "declare each fold as --fold <old path>=<new path> once, with both paths relative to the repository root in normal form (no leading /, no . or .. segment, no doubled slash), where the old path is deleted since the merge base and the new path is a file committed at HEAD, then run bun run move:unchanged <base> --fold <old path>=<new path> again.";
const moveUnchangedChangedRepair =
  "revert non-import edits under tests/ so the move commit changes paths and imports only, then run bun run move:unchanged <base> again.";

export function pathsNamingCommand(runGit?: GitCommandRunner) {
  return command({
    identity: pathsNamingIdentity,
    route: ["paths", "naming"],
    summary: "List every tracked file that names a given source path.",
    input: {
      arguments: [
        {
          name: "path",
          summary:
            "Repository-relative path to search for across tracked files.",
          required: true,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 512,
            choices: null,
            pattern: null,
          },
        },
      ],
      options: [rootOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: pathsNamingIdentity,
        causeCode: succeeded,
        trigger: "git grep completed across tracked files.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "The returned paths match git grep -F -l for the path and its file name.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: pathsNamingIdentity,
        causeCode: "DOMAIN_PATHS_NAMING_INVALID_PATH",
        trigger: "The path argument normalised to an empty search needle.",
        guidance: {
          next: {
            kind: "instruction",
            text: `Repair: ${pathsNamingInvalidPathRepair}`,
          },
        },
        repairAction: `Repair: ${pathsNamingInvalidPathRepair}`,
        independentObservable:
          "Normalising the path argument leaves an empty string.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: pathsNamingIdentity,
        causeCode: "DOMAIN_PATHS_NAMING_GIT_FAILED",
        trigger: "git grep exited with an error.",
        guidance: {
          next: {
            kind: "instruction",
            text: `Repair: ${pathsNamingGitRepair}`,
          },
        },
        repairAction: `Repair: ${pathsNamingGitRepair}`,
        independentObservable: "git grep exited with code > 1 or a signal.",
      }),
    ],
    run: (input, context) => {
      const root = resolveCheckoutRoot(input["--root"]);
      const outcome = findPathsNaming(root, input.path, runGit);
      switch (outcome.kind) {
        case "invalid-path":
          return context.result(
            {
              commandIdentity: pathsNamingIdentity,
              causeCode: "DOMAIN_PATHS_NAMING_INVALID_PATH",
            },
            {
              message: outcome.detail,
              data: null,
              effects: noChange,
            },
          );
        case "git-failed":
          return context.result(
            {
              commandIdentity: pathsNamingIdentity,
              causeCode: "DOMAIN_PATHS_NAMING_GIT_FAILED",
            },
            {
              message: `paths:naming could not search tracked files: ${outcome.detail}. Repair: ${pathsNamingGitRepair}`,
              data: null,
              effects: noChange,
            },
          );
        case "ok": {
          const message =
            outcome.paths.length === 0
              ? `No tracked file names ${outcome.needle}.`
              : outcome.paths.join("\n");
          return context.result(
            { commandIdentity: pathsNamingIdentity, causeCode: succeeded },
            {
              message,
              data: { needle: outcome.needle, paths: [...outcome.paths] },
              effects: noChange,
            },
          );
        }
        default: {
          const unhandled: never = outcome;
          throw new Error(
            `Unhandled paths:naming outcome: ${String(unhandled)}`,
          );
        }
      }
    },
  });
}

const foldOption = {
  name: "--fold",
  aliases: [],
  summary:
    "Declare <old path>=<new path> for a file a move folded into another, so git records no rename pair: the old path must be deleted since the merge base and the new path must exist, and the pair is substituted exactly like a git rename pair (repeatable).",
  required: false,
  repeatable: true,
  value: {
    kind: "string",
    minLength: 3,
    maxLength: 1024,
    choices: null,
    pattern: null,
  },
} as const;

export function moveUnchangedCommand(seams?: MoveUnchangedSeams) {
  return command({
    identity: moveUnchangedIdentity,
    route: ["move", "unchanged"],
    summary:
      "Verify that a move changed only import/from lines under tests/ relative to the merge base.",
    input: {
      arguments: [
        {
          name: "base",
          summary: "Base revision whose merge base with HEAD is diffed.",
          required: true,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 256,
            choices: null,
            pattern: null,
          },
        },
      ],
      options: [rootOption, foldOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: moveUnchangedIdentity,
        causeCode: succeeded,
        trigger:
          "No non-import line under tests/ differs from the merge base with the base revision.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "git diff --find-renames --unified=0 <merge-base> -- tests has no non-import changed lines.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: moveUnchangedIdentity,
        causeCode: "DOMAIN_MOVE_UNCHANGED_CHANGED",
        trigger:
          "At least one non-import line under tests/ differs from the merge base.",
        guidance: {
          next: {
            kind: "instruction",
            text: `Repair: ${moveUnchangedChangedRepair}`,
          },
        },
        repairAction: `Repair: ${moveUnchangedChangedRepair}`,
        independentObservable:
          "At least one added or removed line under tests/ is not an import or from line.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: moveUnchangedIdentity,
        causeCode: "DOMAIN_MOVE_UNCHANGED_GIT_FAILED",
        trigger: "git merge-base or git diff failed.",
        guidance: {
          next: {
            kind: "instruction",
            text: `Repair: ${moveUnchangedGitRepair}`,
          },
        },
        repairAction: `Repair: ${moveUnchangedGitRepair}`,
        independentObservable: "git exited non-zero or terminated on a signal.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: moveUnchangedIdentity,
        causeCode: "DOMAIN_MOVE_UNCHANGED_FOLD_REFUSED",
        trigger:
          "A --fold value is not <old path>=<new path>, holds a path that is absolute, has a . or .. segment or is not in normal form, names an old path twice, names an old path not deleted since the merge base, or names a new path that is not a file committed at HEAD.",
        guidance: {
          next: {
            kind: "instruction",
            text: `Repair: ${moveUnchangedFoldRepair}`,
          },
        },
        repairAction: `Repair: ${moveUnchangedFoldRepair}`,
        independentObservable:
          "git diff --diff-filter=D --name-only <merge-base> does not list the old path, or git cat-file -t HEAD:<new path> does not print blob.",
      }),
    ],
    run: async (input, context) => {
      const root = resolveCheckoutRoot(input["--root"]);
      const outcome = await checkMoveUnchanged(
        root,
        input.base,
        seams ?? checkoutSeams,
        { folds: input["--fold"] ?? [] },
      );
      if (outcome.kind === "fold-refused") {
        return context.result(
          {
            commandIdentity: moveUnchangedIdentity,
            causeCode: "DOMAIN_MOVE_UNCHANGED_FOLD_REFUSED",
          },
          {
            message: `move:unchanged refused a declared fold: ${outcome.detail}. Repair: ${moveUnchangedFoldRepair}`,
            data: null,
            effects: noChange,
          },
        );
      }
      if (outcome.kind === "git-failed") {
        return context.result(
          {
            commandIdentity: moveUnchangedIdentity,
            causeCode: "DOMAIN_MOVE_UNCHANGED_GIT_FAILED",
          },
          {
            message: `move:unchanged could not diff against ${input.base}: ${outcome.detail}. Repair: ${moveUnchangedGitRepair}`,
            data: null,
            effects: noChange,
          },
        );
      }
      if (outcome.kind === "changed") {
        const lines = [
          ...outcome.findings.map(
            (finding) => `${finding.file}: ${finding.line}`,
          ),
          ...outcome.fileRefusals.map(
            (file) => `${file.file}: not judged: ${file.cause}`,
          ),
        ];
        return context.result(
          {
            commandIdentity: moveUnchangedIdentity,
            causeCode: "DOMAIN_MOVE_UNCHANGED_CHANGED",
          },
          {
            message: `${lines.join("\n")}\nRepair: ${moveUnchangedChangedRepair}`,
            data: {
              mergeBase: outcome.mergeBase,
              findings: outcome.findings.map((finding) => ({ ...finding })),
              fileRefusals: outcome.fileRefusals.map((file) => ({ ...file })),
            },
            effects: noChange,
          },
        );
      }
      return context.result(
        { commandIdentity: moveUnchangedIdentity, causeCode: succeeded },
        {
          message: `No non-import test line changed since ${outcome.mergeBase}.`,
          data: { mergeBase: outcome.mergeBase, findings: [] },
          effects: noChange,
        },
      );
    },
  });
}
