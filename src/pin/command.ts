import { resolve } from "node:path";
import type { commonCauses } from "agent-cli-kernel";
import { changing, command, station } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { cliCauses } from "../shared/causes.ts";
import { CliError } from "../shared/cli-error.ts";
import {
  noChange,
  readOnlyDefaults,
  rootOption,
} from "../shared/command-words.ts";
import { type KernelPin, readKernelPin, siblingKernelPath } from "./pin.ts";
import type { KernelSeam } from "../kernel/kernel.ts";
import type { TrialActive } from "../shared/stop-signals.ts";
import { checkoutRoot } from "../shared/programs.ts";
import {
  missingStateHomeMessage,
  missingStateHomeRow,
} from "../shared/state-home.ts";
import { pinBranchCommitHeld, verifyPin } from "./move.ts";
import { pinMoveReport, pinMoveReportText } from "./move-report.ts";
import { moveRepositoryPin } from "./move-repository.ts";
import {
  bindAbortStop,
  classifyMoveTransactionFailure,
  executeRepositoryMove,
  executeTemplateMove,
  moveResultData,
  type MoveTransaction,
  repositoryResultData,
} from "./move-run.ts";
import {
  classifyMoveRefusal,
  classifyRefusal,
  commitArgument,
  kernelOption,
  type moveFailedCause,
  moveRefusalRows,
  moveStateRows,
  pinCauseDefaults,
  pinMoveIdentity,
  pinNoChange,
  pinPathValue,
  pinPlanIdentity,
  pinVerifyIdentity,
  planRefusalCauses,
  planRefusalRows,
  type PreWriteMoveRefusalCause,
  type RestoredMoveFailureCause,
  type stateRefusalCause,
  verifyRefusalCauses,
  verifyRefusalRows,
} from "./refusals.ts";
import { verifyKernelPin } from "./verification.ts";

const requiredRepositoryOption = {
  name: "--repository",
  aliases: [],
  summary: "Path to a generated repository checkout.",
  required: true,
  repeatable: false,
  value: pinPathValue,
} as const;

const optionalRepositoryOption = {
  name: "--repository",
  aliases: [],
  summary:
    "Path to a generated repository checkout. Omit to move the template's own pin.",
  required: false,
  repeatable: false,
  value: pinPathValue,
} as const;

const succeeded = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const identity = "bun-typescript-template.pin.report";
const reportRepair =
  "give a kernel repository that holds both commits, then run pin report again.";

function formatReportError(error: unknown): string {
  if (error instanceof CliError)
    return `${error.message}. Repair: ${error.repair}`;
  const raw = error instanceof Error ? error.message : String(error);
  return raw.includes("Repair:") ? raw : `${raw} Repair: ${reportRepair}`;
}

const revisionValue = {
  kind: "string",
  minLength: 1,
  maxLength: 256,
  choices: null,
  pattern: null,
} as const;

export function pinVerifyCommand(root: string) {
  return command({
    identity: pinVerifyIdentity,
    route: ["pin", "verify"],
    summary:
      "Verify that kernel-pin.json, package.json, and bun.lock agree and that the pinned commit is reachable from the pin's branch.",
    input: {
      arguments: [],
      options: [kernelOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: { diagnostics: true },
    stations: [
      station(cliCauses, {
        ...pinCauseDefaults,
        commandIdentity: pinVerifyIdentity,
        causeCode: "SUCCESS_UNCHANGED",
        trigger: "The pin places agree and the pinned commit is verified.",
        repairAction: null,
        guidance: {
          next: {
            kind: "instruction",
            text: "Check git status and kernel-pin.json if an earlier pin move was interrupted.",
          },
        },
        independentObservable: `${pinVerifyIdentity}:verified`,
      }),
      ...verifyRefusalRows(pinVerifyIdentity),
    ],
    run: (input, context) => {
      try {
        const pin = readKernelPin(root);
        const kernel = input["--kernel"] ?? siblingKernelPath(root, pin);
        const verified = verifyKernelPin(root, kernel).trimEnd();
        context.diagnostics.record(
          "pin.verify.passed",
          { commit: pin.commit, branch: pin.branch },
          "info",
        );
        return context.result(
          {
            commandIdentity: pinVerifyIdentity,
            causeCode: "SUCCESS_UNCHANGED",
          },
          {
            message: verified,
            data: {
              commit: pin.commit,
              branch: pin.branch,
              remote: pin.remote,
              carryOutIdentity: pin.carryOutIdentity,
            },
            effects: pinNoChange,
          },
        );
      } catch (error) {
        const refused = classifyRefusal(error, verifyRefusalCauses);
        if (refused === undefined) throw error;
        context.diagnostics.record(
          "pin.verify.refused",
          { causeCode: refused.causeCode },
          "warning",
        );
        return context.result(
          { commandIdentity: pinVerifyIdentity, causeCode: refused.causeCode },
          { message: refused.message, data: null, effects: pinNoChange },
        );
      }
    },
  });
}

export function pinPlanCommand(root: string) {
  return command({
    identity: pinPlanIdentity,
    route: ["pin", "plan"],
    summary:
      "Preview a kernel Pin move for a generated repository without writing any file or branch.",
    input: {
      arguments: [commitArgument],
      options: [kernelOption, requiredRepositoryOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: { diagnostics: true },
    stations: [
      station(cliCauses, {
        ...pinCauseDefaults,
        commandIdentity: pinPlanIdentity,
        causeCode: "SUCCESS_UNCHANGED",
        trigger: "The repository pin move plan was built with no writes.",
        repairAction: null,
        guidance: { next: { kind: "done" } },
        independentObservable: `${pinPlanIdentity}:planned`,
      }),
      ...planRefusalRows(pinPlanIdentity),
    ],
    run: async (input, context) => {
      try {
        const pin = readKernelPin(root);
        const kernel = {
          repository: input["--kernel"] ?? siblingKernelPath(root, pin),
          commit: input.commit,
        };
        const active: TrialActive = {};
        const outcome = await moveRepositoryPin(
          kernel,
          pin,
          resolve(input["--repository"]),
          true,
          active,
          (seam, currentPin) =>
            verifyPin(
              seam,
              currentPin,
              pinBranchCommitHeld(currentPin, seam.repository),
            ),
        );
        if (!outcome.planOnly) {
          throw new Error("Expected plan-only outcome from pin plan.");
        }
        context.diagnostics.record(
          "pin.plan.completed",
          {
            repository: outcome.repository,
            from: outcome.from,
            to: outcome.to,
          },
          "info",
        );
        return context.result(
          { commandIdentity: pinPlanIdentity, causeCode: "SUCCESS_UNCHANGED" },
          {
            message: outcome.message,
            data: {
              planOnly: true,
              repository: outcome.repository,
              from: outcome.from,
              to: outcome.to,
              ...(outcome.changeset === undefined
                ? {}
                : { changeset: outcome.changeset }),
              report: {
                from: outcome.report.from,
                to: outcome.report.to,
                added: [...outcome.report.added],
                changed: [...outcome.report.changed],
                removed: [...outcome.report.removed],
                log: [...outcome.report.log],
              },
            },
            effects: pinNoChange,
          },
        );
      } catch (error) {
        const refused = classifyRefusal(error, planRefusalCauses);
        if (refused === undefined) throw error;
        context.diagnostics.record(
          "pin.plan.refused",
          { causeCode: refused.causeCode },
          "warning",
        );
        return context.result(
          { commandIdentity: pinPlanIdentity, causeCode: refused.causeCode },
          { message: refused.message, data: null, effects: pinNoChange },
        );
      }
    },
  });
}

export function pinMoveCommand(
  root: string,
  state: ReturnType<typeof stateAddon>,
  home: string | undefined,
) {
  return changing({
    identity: pinMoveIdentity,
    route: ["pin", "move"],
    summary:
      "Move the kernel Pin in the template or in a generated repository after running its checks.",
    input: {
      arguments: [commitArgument],
      options: [kernelOption, optionalRepositoryOption],
      constraints: [],
      deadlineSupported: false,
      additionalArguments: false,
      additionalOptions: false,
    },
    capabilities: { diagnostics: true },
    effectClass: "repository-local",
    effects: ["pin.move"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_PIN_MOVE_HELD",
    unresolvedCaseCause: "DOMAIN_PIN_MOVE_UNRESOLVED",
    stations: [
      station(cliCauses, {
        ...pinCauseDefaults,
        commandIdentity: pinMoveIdentity,
        causeCode: "SUCCESS_COMPLETED",
        trigger: "The kernel Pin was moved and verified.",
        repairAction: null,
        guidance: { next: { kind: "done" } },
        independentObservable: `${pinMoveIdentity}:moved`,
      }),
      ...moveRefusalRows(pinMoveIdentity),
      ...moveStateRows(),
      missingStateHomeRow(pinMoveIdentity),
    ],
    run: async (input, context) => {
      if (home === undefined)
        return context.result(
          {
            commandIdentity: pinMoveIdentity,
            causeCode: "DOMAIN_STATE_HOME_UNSET",
          },
          {
            message: missingStateHomeMessage,
            data: null,
            effects: pinNoChange,
          },
        );
      const active: TrialActive = {};
      const detachAbort = bindAbortStop(context.signal, active);

      const failureHandlers = {
        stateRefused: (
          causeCode: ReturnType<typeof stateRefusalCause>,
          kind: string,
        ) => {
          context.diagnostics.record(
            "pin.move.refused",
            { causeCode, kind },
            "warning",
          );
          return context.result(
            { commandIdentity: pinMoveIdentity, causeCode },
            {
              message: `Pin move could not acquire state coordination (${kind}).`,
              data: null,
              effects: pinNoChange,
            },
          );
        },
        domainRefused: (
          causeCode: PreWriteMoveRefusalCause,
          message: string,
        ) => {
          context.diagnostics.record(
            "pin.move.refused",
            { causeCode },
            "warning",
          );
          return context.result(
            { commandIdentity: pinMoveIdentity, causeCode },
            { message, data: null, effects: pinNoChange },
          );
        },
        restoredFailed: (
          causeCode: RestoredMoveFailureCause,
          message: string,
          proof: Extract<MoveTransaction, { readonly kind: "ran" }>["proof"],
        ) => {
          context.diagnostics.record(
            "pin.move.failed",
            { causeCode, transactionState: proof.transactionState },
            "error",
          );
          return context.result(
            { commandIdentity: pinMoveIdentity, causeCode },
            { message, data: null, transaction: proof },
          );
        },
        failed: (
          causeCode: ReturnType<typeof moveFailedCause>,
          message: string,
          proof: Extract<MoveTransaction, { readonly kind: "ran" }>["proof"],
        ) => {
          context.diagnostics.record(
            "pin.move.failed",
            { causeCode, transactionState: proof.transactionState },
            "error",
          );
          return context.result(
            { commandIdentity: pinMoveIdentity, causeCode },
            { message, data: null, transaction: proof },
          );
        },
      };

      const finishRepository = async (
        targetRepository: string,
        pin: KernelPin,
        kernel: KernelSeam,
      ) => {
        const { tx, movedOutcome, capturedError } = await executeRepositoryMove(
          kernel,
          pin,
          resolve(targetRepository),
          active,
          state,
          context.state,
        );
        const failure = classifyMoveTransactionFailure(
          tx,
          capturedError,
          movedOutcome,
          failureHandlers,
        );
        if (failure !== undefined) return failure;
        if (tx.kind !== "ran" || movedOutcome === undefined) {
          throw new Error("Pin move did not complete.");
        }
        context.diagnostics.record(
          "pin.move.completed",
          {
            repository: movedOutcome.repository,
            branch: movedOutcome.branch,
            from: movedOutcome.from,
            to: movedOutcome.to,
          },
          "info",
        );
        return context.result(
          { commandIdentity: pinMoveIdentity, causeCode: "SUCCESS_COMPLETED" },
          {
            message: movedOutcome.message,
            data: repositoryResultData(movedOutcome),
            transaction: tx.proof,
          },
        );
      };

      const finishTemplate = async (pin: KernelPin, kernel: KernelSeam) => {
        const { tx, moved, capturedError } = await executeTemplateMove(
          root,
          kernel,
          pin,
          active,
          state,
          context.state,
        );
        const failure = classifyMoveTransactionFailure(
          tx,
          capturedError,
          moved,
          failureHandlers,
        );
        if (failure !== undefined) return failure;
        if (tx.kind !== "ran" || moved === undefined) {
          throw new Error("Pin move did not complete.");
        }
        context.diagnostics.record(
          "pin.move.completed",
          {
            from: moved.report.from,
            to: moved.report.to,
            written: [...moved.written],
          },
          "info",
        );
        return context.result(
          { commandIdentity: pinMoveIdentity, causeCode: "SUCCESS_COMPLETED" },
          {
            message: `${pinMoveReportText(moved.report, moved.written)}Moved template Pin from ${moved.report.from} to ${moved.report.to}.`,
            data: moveResultData(moved),
            transaction: tx.proof,
          },
        );
      };

      try {
        const pin = readKernelPin(root);
        const kernel: KernelSeam = {
          repository: input["--kernel"] ?? siblingKernelPath(root, pin),
          commit: input.commit,
        };
        return input["--repository"] !== undefined
          ? await finishRepository(input["--repository"], pin, kernel)
          : await finishTemplate(pin, kernel);
      } catch (error) {
        const refused = classifyMoveRefusal(error, "before-write");
        if (refused === undefined) throw error;
        return failureHandlers.domainRefused(
          refused.causeCode,
          refused.message,
        );
      } finally {
        detachAbort();
      }
    },
  });
}

export function pinReportCommand() {
  return command({
    identity,
    route: ["pin", "report"],
    summary:
      "Report the kernel files added, changed and removed, kernel changesets, and commit log between two kernel commits.",
    input: {
      arguments: [
        {
          name: "from",
          summary: "Starting kernel commit or revision.",
          required: true,
          value: revisionValue,
        },
        {
          name: "to",
          summary: "Target kernel commit or revision.",
          required: true,
          value: revisionValue,
        },
      ],
      options: [kernelOption, rootOption],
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
        trigger:
          "Both commits exist in the kernel repository and the report was built.",
        guidance: { next: { kind: "done" } },
        repairAction: null,
        independentObservable:
          "git ls-tree and git log succeeded for both commits.",
      }),
      station(cliCauses, {
        ...readOnlyDefaults,
        commandIdentity: identity,
        causeCode: "DOMAIN_PIN_REPORT_FAILED",
        trigger:
          "The kernel repository could not be found or does not hold both commits.",
        guidance: { next: { kind: "instruction", text: reportRepair } },
        repairAction: `Repair: ${reportRepair}`,
        independentObservable:
          "Reading kernel-pin.json or running git ls-tree / git log failed.",
      }),
    ],
    run: (input, context) => {
      try {
        const root = resolve(input["--root"] ?? checkoutRoot);
        const repository =
          input["--kernel"] ?? siblingKernelPath(root, readKernelPin(root));
        const report = pinMoveReport(repository, input.from, input.to);
        return context.result(
          { commandIdentity: identity, causeCode: succeeded },
          {
            message: pinMoveReportText(report).trimEnd(),
            data: {
              from: report.from,
              to: report.to,
              ...(report.changesets === undefined
                ? {}
                : {
                    changesets: report.changesets.map((entry) => ({
                      ...entry,
                    })),
                  }),
              added: [...report.added],
              changed: [...report.changed],
              removed: [...report.removed],
              log: [...report.log],
            },
            effects: noChange,
          },
        );
      } catch (error) {
        const message = formatReportError(error);
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_PIN_REPORT_FAILED" },
          { message, data: null, effects: noChange },
        );
      }
    },
  });
}
