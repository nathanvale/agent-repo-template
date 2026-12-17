import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { StateCapability } from "agent-cli-kernel";
import type { TransactionResult } from "agent-cli-kernel/addons/state";
import type { KernelPin } from "./pin.ts";
import type { KernelSeam } from "../kernel/kernel.ts";
import { kernelTrial } from "../kernel-trial/kernel-trial.ts";
import { pinMoveIdentity } from "../shared/pin-refusal-rows.ts";
import type { TrialActive } from "../shared/stop-signals.ts";
import type { FrontDoorState } from "../shared/state-home.ts";
import {
  movePin,
  pinBranchCommitHeld,
  planTemplatePointerMove,
  verifyPin,
  withStopSignals,
} from "./move.ts";
import { RepositoryPinRefusal } from "./move-branch.ts";
import type { RepositoryPinMoveOutcome } from "./move-report.ts";
import { moveRepositoryPin } from "./move-repository.ts";
import {
  classifyMoveRefusal,
  moveFailedCause,
  type PreWriteMoveRefusalCause,
  type RestoredMoveFailureCause,
  stateRefusalCause,
} from "./refusals.ts";

export type PinMoveEffect = "pin.move";
export type MoveTransaction = TransactionResult<PinMoveEffect>;
export type AppliedRepositoryOutcome = Extract<
  RepositoryPinMoveOutcome,
  { readonly planOnly: false }
>;

function placeholderOutcome(
  repository: string,
  commit: string,
): RepositoryPinMoveOutcome {
  return {
    planOnly: true,
    repository,
    from: commit,
    to: commit,
    report: {
      from: commit,
      to: commit,
      added: [],
      changed: [],
      removed: [],
      log: [],
    },
    reportText: "",
    message: "",
  };
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function classifyMoveTransactionFailure<Result>(
  tx: MoveTransaction,
  capturedError: Error | undefined,
  completedValue: unknown,
  onResult: {
    readonly stateRefused: (
      causeCode: ReturnType<typeof stateRefusalCause>,
      kind: string,
    ) => Result;
    readonly domainRefused: (
      causeCode: PreWriteMoveRefusalCause,
      message: string,
    ) => Result;
    readonly restoredFailed: (
      causeCode: RestoredMoveFailureCause,
      message: string,
      proof: Extract<MoveTransaction, { readonly kind: "ran" }>["proof"],
    ) => Result;
    readonly failed: (
      causeCode: ReturnType<typeof moveFailedCause>,
      message: string,
      proof: Extract<MoveTransaction, { readonly kind: "ran" }>["proof"],
    ) => Result;
  },
): Result | undefined {
  if (tx.kind !== "ran") {
    return onResult.stateRefused(stateRefusalCause(tx.kind), tx.kind);
  }
  if (
    tx.proof.transactionState === "unchanged" &&
    capturedError !== undefined
  ) {
    const refused = classifyMoveRefusal(capturedError, "before-write");
    if (refused !== undefined) {
      return onResult.domainRefused(refused.causeCode, refused.message);
    }
    throw capturedError;
  }
  if (
    tx.proof.transactionState === "completed" &&
    completedValue === undefined &&
    capturedError !== undefined
  ) {
    const restoredFailure = classifyMoveRefusal(capturedError, "restored");
    if (restoredFailure !== undefined) {
      return onResult.restoredFailed(
        restoredFailure.causeCode,
        restoredFailure.message,
        tx.proof,
      );
    }
  }
  if (
    tx.proof.transactionState !== "completed" ||
    completedValue === undefined
  ) {
    return onResult.failed(
      moveFailedCause(tx.proof.transactionState),
      capturedError instanceof Error
        ? capturedError.message
        : "Pin move did not complete.",
      tx.proof,
    );
  }
  return undefined;
}

export async function executeRepositoryMove(
  kernel: KernelSeam,
  pin: KernelPin,
  targetRepository: string,
  active: TrialActive,
  state: FrontDoorState,
  stateContext: StateCapability<PinMoveEffect>,
): Promise<{
  readonly tx: MoveTransaction;
  readonly movedOutcome: AppliedRepositoryOutcome | undefined;
  readonly capturedError: Error | undefined;
}> {
  let movedOutcome: AppliedRepositoryOutcome | undefined;
  let capturedError: Error | undefined;
  let completedFailure: RepositoryPinRefusal | undefined;
  let txOutcome: MoveTransaction | undefined;
  await withStopSignals(active, () =>
    moveRepositoryPin(
      kernel,
      pin,
      targetRepository,
      false,
      active,
      (seam, currentPin) =>
        verifyPin(
          seam,
          currentPin,
          pinBranchCommitHeld(currentPin, seam.repository),
        ),
      {
        runWrite: async (resolvedRepository, prepare) => {
          const tx = await state.transaction(
            stateContext,
            {
              command: pinMoveIdentity,
              scope: {
                resources: [
                  { resource: "repository", key: resolvedRepository },
                ],
              },
              facts: {
                repository: resolvedRepository,
                commit: kernel.commit,
              },
            },
            async (transaction) => {
              let apply: () => Promise<RepositoryPinMoveOutcome>;
              try {
                ({ apply } = prepare());
              } catch (error) {
                const failure = toError(error);
                capturedError = failure;
                throw failure;
              }
              await transaction.record(
                "pin.move",
                async () => {
                  try {
                    const result = await apply();
                    if (result.planOnly) {
                      throw new Error("Unexpected plan-only result.");
                    }
                    movedOutcome = result;
                  } catch (error) {
                    const failure = toError(error);
                    capturedError = failure;
                    if (
                      error instanceof RepositoryPinRefusal &&
                      (error.restored || error.gitRestoredOnStop) &&
                      classifyMoveRefusal(error, "restored") !== undefined
                    ) {
                      completedFailure = error;
                      return;
                    }
                    throw failure;
                  }
                },
                () =>
                  Promise.resolve(
                    movedOutcome !== undefined ||
                      completedFailure !== undefined,
                  ),
              );
            },
          );
          txOutcome = tx;
          return (
            movedOutcome ??
            placeholderOutcome(resolvedRepository, kernel.commit)
          );
        },
      },
    ),
  );
  if (txOutcome === undefined) {
    throw new Error("Pin move did not start a state transaction.");
  }
  return { tx: txOutcome, movedOutcome, capturedError };
}

export async function executeTemplateMove(
  root: string,
  kernel: KernelSeam,
  pin: KernelPin,
  active: TrialActive,
  state: FrontDoorState,
  stateContext: StateCapability<PinMoveEffect>,
): Promise<{
  readonly tx: MoveTransaction;
  readonly moved: ReturnType<typeof movePin> | undefined;
  readonly capturedError: Error | undefined;
}> {
  const branchCommit = pinBranchCommitHeld(pin, kernel.repository);
  const repository = verifyPin(kernel, pin, branchCommit);
  planTemplatePointerMove(root, repository, pin, kernel.commit);
  const scopeKey = existsSync(root) ? realpathSync(root) : resolve(root);
  let moved: ReturnType<typeof movePin> | undefined;
  let capturedError: Error | undefined;
  const tx = await state.transaction(
    stateContext,
    {
      command: pinMoveIdentity,
      scope: { resources: [{ resource: "template", key: scopeKey }] },
      facts: { commit: kernel.commit },
    },
    async (transaction) => {
      const folder = mkdtempSync(join(tmpdir(), "kernel-trial-"));
      try {
        let trial: Awaited<ReturnType<typeof kernelTrial>>;
        try {
          trial = await withStopSignals(active, () =>
            kernelTrial({ kernel, folder, active }),
          );
        } catch (error) {
          const failure = toError(error);
          capturedError = failure;
          throw failure;
        }
        await transaction.record(
          "pin.move",
          () => {
            try {
              moved = movePin(trial, root, branchCommit);
              return Promise.resolve();
            } catch (error) {
              const failure = toError(error);
              capturedError = failure;
              return Promise.reject(failure);
            }
          },
          () => Promise.resolve(moved !== undefined),
        );
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  );
  return { tx, moved, capturedError };
}

export function moveResultData(moved: ReturnType<typeof movePin>) {
  return {
    from: moved.report.from,
    to: moved.report.to,
    written: [...moved.written],
    report: {
      from: moved.report.from,
      to: moved.report.to,
      added: [...moved.report.added],
      changed: [...moved.report.changed],
      removed: [...moved.report.removed],
      log: [...moved.report.log],
    },
  };
}

export function repositoryResultData(movedOutcome: AppliedRepositoryOutcome) {
  return {
    repository: movedOutcome.repository,
    from: movedOutcome.from,
    to: movedOutcome.to,
    branch: movedOutcome.branch,
    commit: movedOutcome.commit,
    written: [...movedOutcome.written],
  };
}

export function bindAbortStop(signal: AbortSignal, active: TrialActive) {
  const onAbort = () => {
    active.stoppedBy ??= "SIGTERM";
    active.stop?.();
  };
  signal.addEventListener("abort", onAbort, { once: true });
  return () => {
    signal.removeEventListener("abort", onAbort);
  };
}
