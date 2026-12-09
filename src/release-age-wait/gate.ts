import { resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import {
  baseOption,
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import type { PathBoundary } from "../shared/programs.ts";
import {
  checkoutRoot,
  findGitPrograms,
  gitMissingRepairs,
  gitProgramRunner,
} from "../shared/programs.ts";
import {
  configRepair,
  missingTimeRepair,
  packageRepair,
  registryRepair,
  runReleaseAgeWaitCheck,
} from "./check.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.release-age-wait.gate";
const gitMilliseconds = 60_000;
const defaultBase = "origin/main";
const stationMissingRepair =
  "Install the missing program so it is on PATH: git, or the system env program (part of coreutils).";

export function releaseAgeWaitGateCommand(
  parsePath: PathBoundary,
  environment: Readonly<Record<string, string | undefined>> = process.env,
) {
  return command({
    identity,
    route: ["release-age-wait", "gate"],
    summary:
      "Refuse a branch that pins or locks a package version younger than minimumReleaseAge in bunfig.toml.",
    input: {
      arguments: [],
      options: [rootOption, baseOption],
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
          "No new package versions were added, or every new version meets minimumReleaseAge in bunfig.toml.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "Every new package version against the merge base has an npm publish time at least minimumReleaseAge before the check time.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_RELEASE_AGE_WAIT_UNMET",
        trigger:
          "At least one new pinned or locked package version was published less than minimumReleaseAge ago.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Wait until each named version's allowed time, or pin the previous version, then run release-age-wait gate again.",
          },
        },
        repairAction:
          "Wait until each named version's allowed time, or pin the previous version, then run release-age-wait gate again.",
        independentObservable:
          "At least one new package version has publish time plus minimumReleaseAge after the check time.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_RELEASE_AGE_WAIT_CONFIG_UNREADABLE",
        trigger:
          "bunfig.toml is missing, invalid TOML, or sets an unreadable minimumReleaseAge value.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Set minimumReleaseAge under [install] in bunfig.toml, then run release-age-wait gate again.",
          },
        },
        repairAction: configRepair,
        independentObservable:
          "Bun.TOML.parse fails or minimumReleaseAge is missing or malformed.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_RELEASE_AGE_WAIT_PACKAGE_UNREADABLE",
        trigger:
          "package.json, generated-repository/settings/package.json or bun.lock could not be read or parsed.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Fix the invalid JSON or JSONC syntax in the named dependency file, then run release-age-wait gate again.",
          },
        },
        repairAction: packageRepair,
        independentObservable:
          "JSON.parse or Bun.JSONC.parse fails on a monitored dependency file.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_RELEASE_AGE_WAIT_REGISTRY_FAILED",
        trigger:
          "The npm registry or recorded publish-times file could not be read.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Check network access to https://registry.npmjs.org (or fix the recorded publish-times file), then run release-age-wait gate again.",
          },
        },
        repairAction: registryRepair,
        independentObservable:
          "The registry lookup failed or returned a non-200 or unreadable response.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_RELEASE_AGE_WAIT_PUBLISH_TIME_MISSING",
        trigger:
          "The npm registry metadata has no valid publish time for a new package version.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Confirm the package and version exist on https://registry.npmjs.org with a valid time entry, or pin the previous version, then run release-age-wait gate again.",
          },
        },
        repairAction: missingTimeRepair,
        independentObservable:
          "The package's time map lacks a valid ISO timestamp for the new version.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_RELEASE_AGE_WAIT_GIT_FAILED",
        trigger:
          "The root is not a repository, git could not find the merge base, or git could not read base files.",
        guidance: {
          next: {
            kind: "instruction",
            text: "Run git fetch for the base ref (unshallow a shallow clone), or pass --root a git checkout, then run release-age-wait gate again.",
          },
        },
        repairAction:
          "Run git fetch for the base ref (unshallow a shallow clone), or pass --root a git checkout, then run release-age-wait gate again.",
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
            text: "Install the missing program (git or env) so it is on PATH, then run release-age-wait gate again.",
          },
        },
        repairAction: stationMissingRepair,
        independentObservable:
          "Bun.which('git') or Bun.which('env') returns null.",
      }),
    ],
    run: async (input, context) => {
      const root = resolve(input["--root"] ?? checkoutRoot);
      const base = input["--base"] ?? defaultBase;
      const found = findGitPrograms();
      if (typeof found === "string")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_PROGRAM_MISSING" },
          {
            message: `${found} is not on PATH. Repair: ${gitMissingRepairs[found]}`,
            data: null,
            effects: noChange,
          },
        );
      const outcome = await runReleaseAgeWaitCheck({
        git: gitProgramRunner(
          context.programs,
          parsePath(found.env),
          found.git,
          root,
          gitMilliseconds,
        ),
        root,
        base,
        environment,
      });
      switch (outcome.kind) {
        case "ok":
          return context.result(
            { commandIdentity: identity, causeCode: succeeded },
            {
              message: outcome.message,
              data: {
                base,
                waitSeconds: outcome.waitSeconds,
                checkedCount: outcome.checkedCount,
                violations: [],
              },
              effects: noChange,
            },
          );
        case "unmet":
          return context.result(
            {
              commandIdentity: identity,
              causeCode: "DOMAIN_RELEASE_AGE_WAIT_UNMET",
            },
            {
              message: outcome.message,
              data: {
                base,
                waitSeconds: outcome.waitSeconds,
                checkedCount: outcome.checkedCount,
                violations: outcome.violations,
              },
              effects: noChange,
            },
          );
        case "registry-failed":
          return context.result(
            {
              commandIdentity: identity,
              causeCode: "DOMAIN_RELEASE_AGE_WAIT_REGISTRY_FAILED",
            },
            {
              message: outcome.message,
              data: { base, errors: outcome.errors },
              effects: noChange,
            },
          );
        case "publish-time-missing":
          return context.result(
            {
              commandIdentity: identity,
              causeCode: "DOMAIN_RELEASE_AGE_WAIT_PUBLISH_TIME_MISSING",
            },
            {
              message: outcome.message,
              data: { base, missing: outcome.missing },
              effects: noChange,
            },
          );
        case "refused":
          return context.result(
            { commandIdentity: identity, causeCode: outcome.cause },
            {
              message: outcome.message,
              data: null,
              effects: noChange,
            },
          );
      }
    },
  });
}
