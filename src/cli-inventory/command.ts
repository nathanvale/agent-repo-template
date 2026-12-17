import type { commonCauses } from "agent-cli-kernel";
import { command, station } from "agent-cli-kernel";
import { cliCauses } from "../shared/causes.ts";
import { inventoryApplicationClis } from "./cli-inventory.ts";
import { noChange, readOnlyDefaults } from "../shared/command-words.ts";
import { resolveCheckoutRoot } from "../shared/programs.ts";

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.cli-inventory.check";
const refusedRepair =
  "keep exactly one application CLI entry point in the repository, then run cli-inventory check again.";
const unreadableRepair =
  "fix the unreadable or disallowed path the message names, then run cli-inventory check again.";

export function cliInventoryCheckCommand() {
  return command({
    identity,
    route: ["cli-inventory", "check"],
    summary:
      "Inventory application CLI entry points in a repository and admit it only when exactly one entry exists.",
    input: {
      arguments: [
        {
          name: "root",
          summary:
            "Repository root to inventory (defaults to the repository that holds this CLI).",
          required: false,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 4096,
            choices: null,
            pattern: null,
          },
        },
      ],
      options: [],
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
        trigger: "The repository holds exactly one application CLI entry.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "inventoryApplicationClis returned an array of length 1.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_CLI_INVENTORY_REFUSED",
        trigger:
          "The repository holds zero or more than one application CLI entry.",
        guidance: {
          next: { kind: "instruction", text: `Repair: ${refusedRepair}` },
        },
        repairAction: `Repair: ${refusedRepair}`,
        independentObservable:
          "inventoryApplicationClis returned an array whose length is not 1.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_CLI_INVENTORY_UNREADABLE",
        trigger:
          "The repository path cannot be read or contains a disallowed link, escape or macro.",
        guidance: {
          next: { kind: "instruction", text: `Repair: ${unreadableRepair}` },
        },
        repairAction: `Repair: ${unreadableRepair}`,
        independentObservable: "inventoryApplicationClis threw an error.",
      }),
    ],
    run: async (input, context) => {
      const target = resolveCheckoutRoot(input.root);
      try {
        const entries = await inventoryApplicationClis(target);
        if (entries.length === 1)
          return context.result(
            { commandIdentity: identity, causeCode: succeeded },
            {
              message: `Admitted 1 application CLI entry: ${entries[0]}.`,
              data: { entries, status: "admitted" },
              effects: noChange,
            },
          );
        const list = entries.length === 0 ? "none" : entries.join(", ");
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_CLI_INVENTORY_REFUSED",
          },
          {
            message: `Found ${String(entries.length)} application CLI entries (${list}). Repair: ${refusedRepair}`,
            data: { entries, status: "refused" },
            effects: noChange,
          },
        );
      } catch (error) {
        const reason =
          error instanceof Error ? error.message : "CLI inventory failed";
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_CLI_INVENTORY_UNREADABLE",
          },
          {
            message: `${reason}. Repair: ${unreadableRepair}`,
            data: { status: "refused", reason },
            effects: noChange,
          },
        );
      }
    },
  });
}
