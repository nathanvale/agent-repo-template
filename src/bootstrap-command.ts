import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { resolveRepositoryName } from "./bootstrap-arguments.ts";
import { bootstrapOnKernel } from "./bootstrap.ts";
import { cliCauses } from "./causes.ts";
import { CliError } from "./cli-error.ts";
import { noChange, readOnlyDefaults } from "./command-words.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.bootstrap";
const refusalRepair =
  "fix the destination, source packet, repository name or kernel repository named above, then run bun run bootstrap again.";

const pathValue = {
  kind: "string",
  minLength: 1,
  maxLength: 4096,
  choices: null,
  pattern: null,
} as const;

export function bootstrapCommand() {
  return command({
    identity,
    route: ["bootstrap"],
    summary:
      "Create a Bun TypeScript repository with the kernel at the template's Pin, its kernel lockfile and pointer skills.",
    input: {
      arguments: [],
      options: [
        {
          name: "--destination",
          aliases: [],
          summary: "Empty or absent folder path for the new repository.",
          required: true,
          repeatable: false,
          value: pathValue,
        },
        {
          name: "--source-packet",
          aliases: [],
          summary: "Source packet path (absolute or ~/) or HTTP(S) URL.",
          required: true,
          repeatable: false,
          value: pathValue,
        },
        {
          name: "--name",
          aliases: [],
          summary:
            "Lowercase npm-compatible repository name (defaults to the destination folder name).",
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
    capabilities: {},
    stations: [
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: succeeded,
        trigger: "The generated repository was created at the destination.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "The destination folder holds the generated repository files.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_BOOTSTRAP_REFUSED",
        trigger:
          "The destination, source packet, name, kernel repository or kernel lockfile failed validation.",
        guidance: { next: { kind: "instruction", text: refusalRepair } },
        repairAction: `Repair: ${refusalRepair}`,
        independentObservable:
          "Bootstrap refused the input or could not read the kernel pin or lockfile.",
      }),
    ],
    run: async (input, context) => {
      try {
        const name = resolveRepositoryName(
          input["--destination"],
          input["--name"],
        );
        const result = await bootstrapOnKernel({
          destination: input["--destination"],
          sourcePacket: input["--source-packet"],
          name,
          json: false,
        });
        return context.result(
          { commandIdentity: identity, causeCode: succeeded },
          {
            message: `Created a repository at ${result.destination}, with the kernel at the template's Pin.`,
            data: {
              destination: result.destination,
              generatedFiles: result.generatedFiles,
              runId: result.runId,
              schemaVersion: result.schemaVersion,
              sourcePacket: result.sourcePacket,
              status: result.status,
            },
            effects: noChange,
          },
        );
      } catch (error) {
        const message =
          error instanceof CliError
            ? `${error.message}. Repair: ${error.repair}`
            : error instanceof Error
              ? error.message.includes("Repair:")
                ? error.message
                : `${error.message} Repair: ${refusalRepair}`
              : `${String(error)} Repair: ${refusalRepair}`;
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_BOOTSTRAP_REFUSED" },
          { message, data: null, effects: noChange },
        );
      }
    },
  });
}
