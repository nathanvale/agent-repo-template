import {
  attemptsFile,
  blockedAttemptLimit,
  blockedAttemptsConfirmed,
  blockedAttemptsSoFar,
  writeBlockedAttempts,
} from "./attempts.ts";

export const stopHookAttemptLimit = blockedAttemptLimit;

export function resolveStopHookAttemptsFile(
  home: string,
  realRoot: string,
): string {
  return attemptsFile(home, realRoot);
}

export function readStopHookBlockedAttempts(file: string): number {
  return blockedAttemptsSoFar(file);
}

export function saveStopHookBlockedAttempts(
  file: string,
  realRoot: string,
  blockedAttempts: number,
): Promise<void> {
  return writeBlockedAttempts(file, realRoot, blockedAttempts);
}

export function confirmStopHookBlockedAttempts(
  file: string,
  realRoot: string,
  blockedAttempts: number,
): Promise<boolean> {
  return blockedAttemptsConfirmed(file, realRoot, blockedAttempts);
}
