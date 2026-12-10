import { constants } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ProgramsCapability, StateCapability } from "agent-cli-kernel";
import { station } from "agent-cli-kernel";
import type { TransactionResult } from "agent-cli-kernel/addons/state";
import { cliCauses } from "../shared/causes.ts";
import {
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import type { PathBoundary } from "../shared/programs.ts";
import { type FrontDoorState, resolvedPathOf } from "../shared/state-home.ts";
import { flakyTestsFile, misplacedFlakyTestsFile } from "./report.ts";
import type { Detection, DetectionInput } from "./rerun.ts";
import { detectFlakyTests, rerunCount } from "./rerun.ts";
import { flakyTestsText, recordedAfter, testWords } from "./rules.ts";

const writeNoFollow =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_TRUNC |
  constants.O_NOFOLLOW;

const packageOption = {
  name: "--package",
  aliases: [],
  summary:
    "Rerun this package's tests, such as bun-typescript-template (repeatable).",
  required: false,
  repeatable: true,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 214,
    choices: null,
    pattern: null,
  },
} as const;

const allOption = {
  name: "--all",
  aliases: [],
  summary: "Rerun the repository's tests (takes minutes).",
  required: false,
  repeatable: false,
  value: null,
} as const;

export const detectionOptions = [rootOption, packageOption, allOption] as const;

export const detectionConstraints = [
  { kind: "exclusive", members: ["--all", "--package"] },
] as const;

export const recordWords = "bun src/cli.ts tests flaky record";

const runFailedRepair =
  "run the repository's tests with bun run test, repair what stops bun test from writing a complete JUnit report, then run the command again.";
const scopeMissingRepair =
  "pass --all to rerun the repository's tests, or --package <name> for its package, then run the command again.";
const packageUnknownRepair =
  "name this repository's package from package.json, or pass --all, then run the command again.";
const fileUnreadableRepair = `restore ${flakyTestsFile} from git, or remove it so the next ${recordWords} writes it again.`;

export function detectionFailureStations<const Identity extends string>(
  identity: Identity,
) {
  return [
    station(cliCauses, {
      ...readOnlyDefaults,
      commandIdentity: identity,
      causeCode: "DOMAIN_FLAKY_TESTS_SCOPE_MISSING",
      trigger: "Neither --all nor --package names which packages to rerun.",
      guidance: {
        next: {
          kind: "instruction",
          text: "Pass --all or --package, then run the command again.",
        },
      },
      repairAction: scopeMissingRepair,
      independentObservable: "The invocation carries neither option.",
    }),
    station(cliCauses, {
      ...readOnlyDefaults,
      commandIdentity: identity,
      causeCode: "DOMAIN_FLAKY_TESTS_RUN_FAILED",
      trigger: `bun test --rerun-each ${String(rerunCount)} wrote no complete JUnit report, or timed out.`,
      guidance: {
        next: {
          kind: "instruction",
          text: "Repair the test run the message names, then run the command again.",
        },
      },
      repairAction: runFailedRepair,
      independentObservable:
        "The JUnit report file is missing, empty or truncated.",
    }),
    station(cliCauses, {
      ...readOnlyDefaults,
      commandIdentity: identity,
      causeCode: "DOMAIN_FLAKY_TESTS_PACKAGE_UNKNOWN",
      trigger:
        "A --package value does not match the repository's package name.",
      guidance: {
        next: {
          kind: "instruction",
          text: "Pass the repository's package name from package.json, or --all, then run the command again.",
        },
      },
      repairAction: packageUnknownRepair,
      independentObservable:
        "The named package does not match package.json name.",
    }),
    station(cliCauses, {
      ...readOnlyDefaults,
      commandIdentity: identity,
      causeCode: "DOMAIN_FLAKY_TESTS_FILE_UNREADABLE",
      trigger: `${flakyTestsFile} is not JSON, an entry lacks its package, file, name or reason, or the file is a symlink or lies outside the checkout.`,
      guidance: {
        next: {
          kind: "instruction",
          text: `Restore ${flakyTestsFile}, then run the command again.`,
        },
      },
      repairAction: fileUnreadableRepair,
      independentObservable: `Parsing ${flakyTestsFile} threw.`,
    }),
  ] as const;
}

function detectionFailure(
  detection: Exclude<Detection, { readonly kind: "detected" }>,
) {
  const facts = (message: string) =>
    ({ message, data: null, effects: noChange }) as const;
  if (detection.kind === "run-failed")
    return {
      causeCode: "DOMAIN_FLAKY_TESTS_RUN_FAILED",
      facts: facts(
        `The flaky-test rerun failed for ${detection.detail}. Repair: ${runFailedRepair}`,
      ),
    } as const;
  if (detection.kind === "scope-missing")
    return {
      causeCode: "DOMAIN_FLAKY_TESTS_SCOPE_MISSING",
      facts: facts(
        `Nothing was rerun: name the package or pass --all. Repair: ${scopeMissingRepair}`,
      ),
    } as const;
  if (detection.kind === "unknown-package")
    return {
      causeCode: "DOMAIN_FLAKY_TESTS_PACKAGE_UNKNOWN",
      facts: facts(
        `No package in this repository is named ${detection.names.join(", ")}. Repair: ${packageUnknownRepair}`,
      ),
    } as const;
  return {
    causeCode: "DOMAIN_FLAKY_TESTS_FILE_UNREADABLE",
    facts: facts(detection.detail),
  } as const;
}

export function flakyTestsReport(
  detection: Extract<Detection, { readonly kind: "detected" }>,
) {
  return {
    root: detection.root,
    reruns: rerunCount,
    packages: detection.packages.map((rerun) => ({
      package: rerun.package,
      folder: rerun.folder,
      seed: rerun.seed,
      tests: rerun.observed.length,
    })),
    newFlaky: detection.change.fresh.map((test) => ({ ...test })),
    stillFlaky: detection.change.stillFlaky.map((test) => ({ ...test })),
    healed: detection.change.healed.map((test) => ({ ...test })),
    alwaysFailing: detection.failing.map((test) => ({ ...test })),
  };
}

export type Detected = Extract<Detection, { readonly kind: "detected" }>;

export async function detectOrRefuse<Refusal>(
  programs: ProgramsCapability,
  parsePath: PathBoundary,
  input: DetectionInput,
  refuse: (failure: ReturnType<typeof detectionFailure>) => Refusal,
): Promise<
  | { readonly ok: true; readonly detection: Detected }
  | { readonly ok: false; readonly refusal: Refusal }
> {
  const detection = await detectFlakyTests(programs, parsePath, input);
  return detection.kind === "detected"
    ? { ok: true, detection }
    : { ok: false, refusal: refuse(detectionFailure(detection)) };
}

export function detectedFlakyTestWords(detection: Detected): {
  readonly fresh: readonly string[];
  readonly healed: readonly string[];
} {
  return {
    fresh: detection.change.fresh.map(testWords),
    healed: detection.change.healed.map(testWords),
  };
}

export type FlakyTestsRecordOutcome =
  | { readonly kind: "misplaced"; readonly misplaced: string }
  | {
      readonly kind: "transaction";
      readonly outcome: TransactionResult<"flaky-tests.write">;
    };

export async function recordFlakyTestsChange(request: {
  readonly state: FrontDoorState;
  readonly stateCap: StateCapability<"flaky-tests.write">;
  readonly identity: string;
  readonly effect: "flaky-tests.write";
  readonly detection: Detected;
  readonly reason: string;
  readonly fresh: readonly string[];
  readonly removed: readonly string[];
}): Promise<FlakyTestsRecordOutcome> {
  const {
    state,
    stateCap,
    identity,
    effect,
    detection,
    reason,
    fresh,
    removed,
  } = request;
  const root = detection.root;
  const path = join(root, flakyTestsFile);
  const misplaced = misplacedFlakyTestsFile(root, path);
  if (misplaced !== null) return { kind: "misplaced", misplaced } as const;
  const text = flakyTestsText(
    recordedAfter(detection.recorded, detection.change, reason),
  );
  const outcome = await state.transaction(
    stateCap,
    {
      command: identity,
      scope: {
        resources: [
          { resource: "flaky-tests-file", key: resolvedPathOf(path) },
        ],
      },
      facts: { root, added: fresh, removed },
    },
    async (transaction) => {
      await transaction.record(
        effect,
        async () => {
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, text, { flag: writeNoFollow });
        },
        async () => (await readFile(path, "utf8")) === text,
      );
    },
  );
  return { kind: "transaction", outcome } as const;
}
