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
  RepositoryUnreadableError,
  runTestArea,
  type TestAreaOutcome,
} from "./test-area.ts";

const succeeded =
  "SUCCESS_UNCHANGED" as const satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.test.area";
const outputLimit = 65_536;

const repairFor = {
  DOMAIN_TEST_AREA_EMPTY:
    "restore their tests, or remove them from testAreas, then run bun run test:area <area> again.",
  DOMAIN_TEST_AREA_SHARED:
    "rename an area in testAreas, or a subfolder, then run bun run test:area <area> again.",
  DOMAIN_TEST_AREA_UNKNOWN:
    "pass one of the valid areas listed above, then run bun run test:area again.",
  DOMAIN_TEST_AREA_UNREADABLE:
    "fix or restore repository.json at the repository root, then run bun run test:area <area> again.",
  DOMAIN_TEST_AREA_NOT_READY:
    "apply each failed check's repair, then run bun run test:area again.",
  DOMAIN_TEST_AREA_FAILED:
    "fix the failing tests above, then run bun run test:area again.",
} as const;

function areaFields(
  causeCode: keyof typeof repairFor,
  trigger: string,
  independentObservable: string,
) {
  const repair: string = repairFor[causeCode];
  return {
    ...readOnlyDefaults,
    commandIdentity: identity,
    trigger,
    guidance: { next: { kind: "instruction", text: repair } },
    repairAction: `Repair: ${repair}`,
    independentObservable,
  } as const;
}

function bunTestOptions(input: {
  readonly "--test-name-pattern"?: string | undefined;
  readonly "--bail"?: boolean | undefined;
  readonly "--timeout"?: number | undefined;
  readonly "--bun-test-option"?: readonly string[] | undefined;
}): string[] {
  return [
    ...(input["--test-name-pattern"] === undefined
      ? []
      : ["-t", input["--test-name-pattern"]]),
    ...(input["--bail"] === true ? ["--bail"] : []),
    ...(input["--timeout"] === undefined
      ? []
      : ["--timeout", String(input["--timeout"])]),
    ...(input["--bun-test-option"] ?? []),
  ];
}

function outcomeFacts(outcome: TestAreaOutcome) {
  if (outcome.kind === "empty")
    return {
      causeCode: "DOMAIN_TEST_AREA_EMPTY" as const,
      message: `repository.json has test areas with no test file: ${outcome.areas.join(", ")}. Repair: ${repairFor.DOMAIN_TEST_AREA_EMPTY}`,
      data: null,
    };
  if (outcome.kind === "shared")
    return {
      causeCode: "DOMAIN_TEST_AREA_SHARED" as const,
      message: `repository.json gives one test area name to several folders: ${outcome.areas.join("; ")}. Repair: ${repairFor.DOMAIN_TEST_AREA_SHARED}`,
      data: null,
    };
  if (outcome.kind === "unknown")
    return {
      causeCode: "DOMAIN_TEST_AREA_UNKNOWN" as const,
      message: `${outcome.area === "" ? "No area given." : `Unknown area "${outcome.area}".`} Valid areas: ${outcome.valid.join(", ")}. Repair: ${repairFor.DOMAIN_TEST_AREA_UNKNOWN}`,
      data: { area: outcome.area, valid: [...outcome.valid] },
    };
  if (outcome.kind === "not-ready")
    return {
      causeCode: "DOMAIN_TEST_AREA_NOT_READY" as const,
      message: `${outcome.report.trimEnd()} Repair: ${repairFor.DOMAIN_TEST_AREA_NOT_READY}`,
      data: null,
    };
  if (outcome.kind === "failed")
    return {
      causeCode: "DOMAIN_TEST_AREA_FAILED" as const,
      message: `${tail(outcome.output)}\nRepair: ${repairFor.DOMAIN_TEST_AREA_FAILED}`,
      data: {
        area: outcome.area,
        paths: [...outcome.paths],
        exitCode: outcome.exitCode,
        output: tail(outcome.output),
      },
    };
  return {
    causeCode: succeeded,
    message: tail(outcome.output),
    data: {
      area: outcome.area,
      paths: [...outcome.paths],
      output: tail(outcome.output),
    },
  };
}

function tail(text: string): string {
  const trimmed = text.trimEnd();
  return trimmed.length > outputLimit
    ? `...${trimmed.slice(trimmed.length - outputLimit + 3)}`
    : trimmed;
}

export function testAreaCommand() {
  return command({
    identity,
    route: ["test", "area"],
    summary:
      "Run one named test area from repository.json after checking readiness with the doctor.",
    input: {
      arguments: [
        {
          name: "area",
          summary:
            "Test area name declared in repository.json; without one, the valid areas are listed.",
          required: false,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 128,
            choices: null,
            pattern: null,
          },
        },
      ],
      options: [
        rootOption,
        {
          name: "--test-name-pattern",
          aliases: ["-t"],
          summary: "Filter tests by name pattern (forwarded to bun test -t).",
          required: false,
          repeatable: false,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 512,
            choices: null,
            pattern: null,
          },
        },
        {
          name: "--bail",
          aliases: [],
          summary: "Stop the test run after the first failure.",
          required: false,
          repeatable: false,
          value: null,
        },
        {
          name: "--timeout",
          aliases: [],
          summary: "Per-test timeout in milliseconds.",
          required: false,
          repeatable: false,
          value: { kind: "integer", minimum: 1, maximum: 600_000 },
        },
        {
          name: "--bun-test-option",
          aliases: [],
          summary:
            "Additional option token forwarded to bun test (repeatable; pass leading-dash values with =).",
          required: false,
          repeatable: true,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 512,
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
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: succeeded,
        trigger: "The doctor passed and every test in the area passed.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable: "bun test exited 0 for the area's test paths.",
      }),
      station(cliCauses, {
        ...areaFields(
          "DOMAIN_TEST_AREA_EMPTY",
          "repository.json declares a test area that holds no test file.",
          "A declared folder in repository.json has no *.test.ts file.",
        ),
        causeCode: "DOMAIN_TEST_AREA_EMPTY",
      }),
      station(cliCauses, {
        ...areaFields(
          "DOMAIN_TEST_AREA_SHARED",
          "repository.json gives one test area name to several folders.",
          "Two declared areas or subfolders share the same name.",
        ),
        causeCode: "DOMAIN_TEST_AREA_SHARED",
      }),
      station(cliCauses, {
        ...areaFields(
          "DOMAIN_TEST_AREA_UNKNOWN",
          "No area was given, or the named area is not declared in repository.json.",
          "The area argument is missing or does not match any area discovered from repository.json.",
        ),
        causeCode: "DOMAIN_TEST_AREA_UNKNOWN",
      }),
      station(cliCauses, {
        ...areaFields(
          "DOMAIN_TEST_AREA_UNREADABLE",
          "repository.json is missing, unreadable, or malformed at the repository root.",
          "Reading or validating repository.json failed.",
        ),
        causeCode: "DOMAIN_TEST_AREA_UNREADABLE",
      }),
      station(cliCauses, {
        ...areaFields(
          "DOMAIN_TEST_AREA_NOT_READY",
          "The doctor reported a failing readiness check, so no test ran.",
          "The doctor report holds a FAIL line.",
        ),
        causeCode: "DOMAIN_TEST_AREA_NOT_READY",
      }),
      station(cliCauses, {
        ...areaFields(
          "DOMAIN_TEST_AREA_FAILED",
          "At least one test in the area failed.",
          "scripts/test-run.ts exited non-zero for the area's test paths.",
        ),
        causeCode: "DOMAIN_TEST_AREA_FAILED",
      }),
    ],
    run: async (input, context) => {
      const root = resolveCheckoutRoot(input["--root"]);
      let outcome: TestAreaOutcome;
      try {
        outcome = await runTestArea(
          root,
          input.area ?? "",
          bunTestOptions(input),
        );
      } catch (error) {
        if (!(error instanceof RepositoryUnreadableError)) throw error;
        const message = error.message.includes("Repair:")
          ? error.message
          : `${error.message} Repair: ${repairFor.DOMAIN_TEST_AREA_UNREADABLE}`;
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_TEST_AREA_UNREADABLE",
          },
          { message, data: null, effects: noChange },
        );
      }
      const { causeCode, message, data } = outcomeFacts(outcome);
      return context.result(
        { commandIdentity: identity, causeCode },
        { message, data, effects: noChange },
      );
    },
  });
}
