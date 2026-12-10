import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { ProgramsCapability } from "agent-cli-kernel";
import type { PathBoundary } from "../shared/programs.ts";
import { boundedMessage, failureWords, runTurboTasks } from "../turbo/turbo.ts";

export const blockedAttemptLimit = 3;

const hookTasks = ["build", "test", "--affected"] as const;

export type HookLook =
  | { readonly passed: true; readonly words: string }
  | {
      readonly passed: false;
      readonly causeCode:
        | "DOMAIN_STOP_HOOK_BLOCKED"
        | "DOMAIN_STOP_HOOK_PROGRAM_MISSING";
      readonly words: string;
      readonly output: string;
      readonly repair: string;
    };

export async function lookAtTasks(
  programs: ProgramsCapability,
  parsePath: PathBoundary,
  root: string,
  taskMilliseconds: number,
  fixRepair: string,
): Promise<HookLook> {
  const limit = String(blockedAttemptLimit);
  const ran = await runTurboTasks(
    programs,
    parsePath,
    root,
    hookTasks,
    taskMilliseconds,
  );
  if (ran.kind === "passed")
    return { passed: true, words: "turbo run build test --affected passed" };
  if (ran.kind === "missing")
    return {
      passed: false,
      causeCode: "DOMAIN_STOP_HOOK_PROGRAM_MISSING",
      words: `turbo cannot run (${ran.detail})`,
      output: "",
      repair:
        ran.program === "turbo"
          ? `run bun install --frozen-lockfile, then stop again. After ${limit} blocked stops in a row the Stop hook steps aside once.`
          : `install the env program on PATH, then stop again. After ${limit} blocked stops in a row the Stop hook steps aside once.`,
    };
  return {
    passed: false,
    causeCode: "DOMAIN_STOP_HOOK_BLOCKED",
    words: failureWords(ran.failed, ran.note),
    output: ran.output,
    repair: fixRepair,
  };
}

export function blockedStopMessage(
  attempt: number,
  looked: Extract<HookLook, { readonly passed: false }>,
): string {
  return boundedMessage(
    `Stop blocked (attempt ${String(attempt)} of ${String(blockedAttemptLimit)}), failed: ${looked.words}`,
    looked.output,
    looked.repair,
  );
}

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
  const folder = dirname(file);
  await mkdir(folder, { recursive: true });
  const temp = join(
    folder,
    `.${basename(file)}.${String(process.pid)}.${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temp, attemptsText(realRoot, blockedAttempts));
    await rename(temp, file);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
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
