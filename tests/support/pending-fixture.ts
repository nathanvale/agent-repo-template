import type { CauseTable } from "agent-cli-kernel";
import {
  changing,
  command,
  commonCauses,
  contractFor,
  runInProcess,
  station,
} from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";

const holdIdentity = "bun-typescript-template.hold";
const reportIdentity = "bun-typescript-template.hold-report";

const handoffRow = {
  outcome: "refused",
  transactionState: "unchanged",
  failureClass: "domain",
  exitCode: 3,
  retryable: false,
  guidance: "handoff",
} as const;

const causes = {
  ...commonCauses,
  DOMAIN_HOLD_HELD: handoffRow,
  DOMAIN_HOLD_UNRESOLVED: handoffRow,
  DOMAIN_HOLD_UNCONFIRMED: {
    ...handoffRow,
    outcome: "failed",
    transactionState: "unknown",
  },
} as const satisfies CauseTable;

const words = {
  retryDelayPolicy: { kind: "none" },
  reachability: "required",
  unreachableRationale: null,
} as const;

const noInput = {
  arguments: [],
  options: [],
  constraints: [],
  deadlineSupported: false,
  additionalArguments: false,
  additionalOptions: false,
} as const;

const reportStep = {
  kind: "command",
  command: reportIdentity,
  args: [],
} as const;

export async function whileScopeHeld<T>(
  stateHome: string,
  resource: string,
  key: string,
  during: () => T,
): Promise<T> {
  const held = await holdScope(stateHome, resource, key, during, true);
  if (held === undefined) throw new Error("The scope holder did not run.");
  return held.value;
}

export async function leaveUnresolvedCase(
  stateHome: string,
  resource: string,
  key: string,
): Promise<void> {
  await holdScope(stateHome, resource, key, () => null, false);
}

async function holdScope<T>(
  stateHome: string,
  resource: string,
  key: string,
  during: () => T,
  confirmed: boolean,
): Promise<{ readonly value: T } | undefined> {
  const state = stateAddon({ root: stateHome, report: reportIdentity });
  const box: { held?: { readonly value: T } } = {};
  const hold = changing({
    identity: holdIdentity,
    route: ["hold"],
    summary: "Hold one scope of the front door state while a test runs.",
    input: noInput,
    capabilities: {},
    effectClass: "repository-local",
    effects: ["hold.scope"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_HOLD_HELD",
    unresolvedCaseCause: "DOMAIN_HOLD_UNRESOLVED",
    stations: [
      station(causes, {
        ...words,
        commandIdentity: holdIdentity,
        causeCode: "SUCCESS_COMPLETED",
        trigger: "The scope was held while the test ran.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable: "hold:ran",
      }),
      station(causes, {
        ...words,
        commandIdentity: holdIdentity,
        causeCode: "DOMAIN_HOLD_HELD",
        trigger: "Held elsewhere.",
        guidance: {
          handoff: { owner: "human", reason: "Held.", inspect: [reportStep] },
        },
        repairAction: "Wait.",
        independentObservable: "hold:held",
      }),
      station(causes, {
        ...words,
        commandIdentity: holdIdentity,
        causeCode: "DOMAIN_HOLD_UNCONFIRMED",
        trigger: "Unconfirmed.",
        guidance: {
          handoff: {
            owner: "human",
            reason: "Unconfirmed.",
            inspect: [reportStep],
          },
        },
        repairAction: "Inspect.",
        independentObservable: "hold:unconfirmed",
      }),
      station(causes, {
        ...words,
        commandIdentity: holdIdentity,
        causeCode: "DOMAIN_HOLD_UNRESOLVED",
        trigger: "Unresolved.",
        guidance: {
          handoff: {
            owner: "human",
            reason: "Unresolved.",
            inspect: [reportStep],
          },
        },
        repairAction: "Inspect.",
        independentObservable: "hold:unresolved",
      }),
    ],
    run: async (_input, context) => {
      const outcome = await state.transaction(
        context.state,
        { command: holdIdentity, scope: { resources: [{ resource, key }] } },
        async (transaction) => {
          await transaction.record(
            "hold.scope",
            () => {
              box.held = { value: during() };
              return Promise.resolve();
            },
            () => Promise.resolve(confirmed),
          );
        },
      );
      if (outcome.kind !== "ran")
        throw new Error(`The test could not hold the scope: ${outcome.kind}.`);
      if (outcome.proof.transactionState !== "completed")
        return context.result(
          {
            commandIdentity: holdIdentity,
            causeCode: "DOMAIN_HOLD_UNCONFIRMED",
          },
          {
            message: "Left unresolved.",
            data: null,
            transaction: outcome.proof,
          },
        );
      return context.result(
        { commandIdentity: holdIdentity, causeCode: "SUCCESS_COMPLETED" },
        { message: "Held.", data: null, transaction: outcome.proof },
      );
    },
  });
  const report = command({
    identity: reportIdentity,
    route: ["hold-report"],
    summary: "Report nothing.",
    input: noInput,
    capabilities: {},
    stations: [
      station(causes, {
        ...words,
        commandIdentity: reportIdentity,
        causeCode: "SUCCESS_UNCHANGED",
        trigger: "Read.",
        guidance: { next: { kind: "instruction", text: "Inspect it." } },
        repairAction: null,
        independentObservable: "hold-report:read",
      }),
    ],
    run: (_input, context) =>
      context.result(
        { commandIdentity: reportIdentity, causeCode: "SUCCESS_UNCHANGED" },
        {
          message: "Nothing.",
          data: null,
          effects: {
            completed: [],
            remaining: [],
            uncertain: [],
            inventoryComplete: true,
          },
        },
      ),
  });
  const contract = contractFor({
    cli: "bun-typescript-template",
    commands: [hold, report],
    causes,
    state: state.descriptor,
    installedAddons: ["state"],
  });
  const ran = await runInProcess(contract, {
    emergencyRecord: state.emergencyRecord,
  })(["hold", "--json"]);
  const expectedExit = confirmed ? 0 : 3;
  if (ran.kind !== "envelope" || ran.exitCode !== expectedExit)
    throw new Error(`The scope holder did not run: ${JSON.stringify(ran)}`);
  return box.held;
}
