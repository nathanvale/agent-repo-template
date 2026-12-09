export type TrialActive = {
  stop?: (() => void) | undefined;
  stoppedBy?: string;
};

const stopSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

export async function withStopSignals<Result>(
  active: TrialActive,
  work: () => Promise<Result>,
): Promise<Result> {
  const stop = (signal: string) => {
    active.stoppedBy ??= signal;
    active.stop?.();
  };
  for (const signal of stopSignals) process.prependListener(signal, stop);
  try {
    return await work();
  } finally {
    for (const signal of stopSignals) process.off(signal, stop);
  }
}
