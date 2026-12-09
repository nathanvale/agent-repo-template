import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import { noChange, readOnlyDefaults } from "../shared/command-words.ts";
import type { PathBoundary } from "../shared/programs.ts";
import { flakyTestsFile } from "./report.ts";
import { rerunCount } from "./rerun.ts";
import {
  detectionConstraints,
  detectionFailureStations,
  detectionOptions,
  detectOrRefuse,
  flakyTestsReport,
  recordWords,
} from "./results.ts";
import { testWords } from "./rules.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.tests.flaky";
const newRepair = `fix the root cause of each new flaky test (shared state, test order, time, randomness or a race: tests wait on events, never on sleeps), then run bun src/cli.ts tests flaky again. Only when a test cannot be fixed now, acknowledge it with ${recordWords} --all --reason, which adds it to ${flakyTestsFile}.`;

export function flakyTestsCommand(parsePath: PathBoundary) {
  return command({
    identity,
    route: ["tests", "flaky"],
    summary: `Rerun the repository's tests ${String(rerunCount)} times in random order and report every test whose results disagree, against ${flakyTestsFile}; changes nothing.`,
    input: {
      arguments: [],
      options: detectionOptions,
      constraints: detectionConstraints,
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
        trigger: `No test flaked that ${flakyTestsFile} does not already list.`,
        guidance: {
          next: {
            kind: "instruction",
            text: `When healed lists tests, run ${recordWords} --all so ${flakyTestsFile} shrinks.`,
          },
        },
        repairAction: null,
        independentObservable:
          "Every test whose reruns disagreed is listed in the flaky-tests file.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_FLAKY_TESTS_NEW",
        trigger: `A test passed and failed across the reruns, and ${flakyTestsFile} does not list it.`,
        guidance: {
          next: {
            kind: "instruction",
            text: "Fix each new flaky test's root cause, then run tests flaky again.",
          },
        },
        repairAction: newRepair,
        independentObservable:
          "A JUnit report holds a passed and a failed run of one unlisted test.",
      }),
      ...detectionFailureStations(identity),
    ],
    run: async (input, context) => {
      const found = await detectOrRefuse(
        context.programs,
        parsePath,
        input,
        ({ causeCode, facts }) =>
          context.result({ causeCode, commandIdentity: identity }, facts),
      );
      if (!found.ok) return found.refusal;
      const report = flakyTestsReport(found.detection);
      const { detection } = found;
      const fresh = detection.change.fresh.map(testWords);
      if (fresh.length > 0)
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_FLAKY_TESTS_NEW" },
          {
            message: `${String(fresh.length)} new flaky test${fresh.length === 1 ? "" : "s"}: ${fresh.join("; ")}. Repair: for ${fresh.join("; ")}, ${newRepair}`,
            data: report,
            effects: noChange,
          },
        );
      const healed = detection.change.healed.map(testWords);
      return context.result(
        { commandIdentity: identity, causeCode: succeeded },
        {
          message: `No new flaky tests across ${String(detection.packages.length)} package${detection.packages.length === 1 ? "" : "s"}; ${String(detection.change.stillFlaky.length)} known-flaky still flaking${healed.length === 0 ? "" : `; ${String(healed.length)} healed (${healed.join("; ")}): run ${recordWords} --all to drop them`}.`,
          data: report,
          effects: noChange,
        },
      );
    },
  });
}
