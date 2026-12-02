import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const blockedAttemptLimit = 3;

export function attemptsFile(home: string, realRoot: string): string {
  const digest = createHash("sha256").update(realRoot).digest("hex");
  return join(home, "stop-hook", `${digest}.json`);
}

function attemptsText(realRoot: string, blockedAttempts: number): string {
  return `${JSON.stringify({ root: realRoot, blockedAttempts })}\n`;
}

function countOf(parsed: unknown): unknown {
  return typeof parsed === "object" && parsed !== null
    ? Object.getOwnPropertyDescriptor(parsed, "blockedAttempts")?.value
    : undefined;
}

export function blockedAttemptsSoFar(file: string): number {
  if (!existsSync(file)) return 0;
  try {
    const count = countOf(JSON.parse(readFileSync(file, "utf8")));
    return typeof count === "number" && Number.isSafeInteger(count) && count > 0
      ? count
      : 0;
  } catch {
    return 0;
  }
}

export async function writeBlockedAttempts(
  file: string,
  realRoot: string,
  blockedAttempts: number,
): Promise<void> {
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, attemptsText(realRoot, blockedAttempts));
}

export async function blockedAttemptsConfirmed(
  file: string,
  realRoot: string,
  blockedAttempts: number,
): Promise<boolean> {
  return (
    (await readFile(file, "utf8")) === attemptsText(realRoot, blockedAttempts)
  );
}
