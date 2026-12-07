import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { gitOrThrow } from "./git.ts";
import { quoted } from "./patch.ts";
import {
  type Fault,
  faultRecordsFolder,
  parseFault,
  patchFolder,
  readRecordsOrThrow,
  recordFilePath,
} from "./records.ts";

export type PreparedPlantedFault =
  | {
      readonly kind: "ready";
      readonly fault: Fault;
      readonly reverse: string;
      readonly sourcePath: string;
    }
  | {
      readonly kind: "unchanged";
      readonly short: string;
      readonly sourcePath: string;
    };

export function preparePlantedFault(
  root: string,
  sha: string,
  sourcePath: string,
  testFile: string,
  title: string,
): PreparedPlantedFault {
  const full = gitOrThrow(root, [
    "rev-parse",
    "--verify",
    `${sha}^{commit}`,
  ]).trim();
  const short = gitOrThrow(root, ["rev-parse", "--short", full]).trim();
  const subject = gitOrThrow(root, ["log", "-1", "--format=%s", full]).trim();
  const reverse = gitOrThrow(root, [
    "diff",
    full,
    `${full}^`,
    "--",
    sourcePath,
  ]);
  if (reverse === "") return { kind: "unchanged", short, sourcePath };
  const id = `${short}-${basename(sourcePath).replace(/\.[^.]+$/, "")}`;
  const fault = parseFault(
    {
      id,
      patch: `${patchFolder}/${id}.patch`,
      testFile,
      title,
      source: `${short} ${subject}`,
    },
    "planted-fault:add",
    root,
  );
  return {
    kind: "ready",
    fault,
    reverse,
    sourcePath,
  };
}

function addPlantedFault(
  root: string,
  sha: string,
  sourcePath: string,
  testFile: string,
  title: string,
) {
  const prepared = preparePlantedFault(root, sha, sourcePath, testFile, title);
  if (prepared.kind !== "ready") return prepared;
  const faults = readRecordsOrThrow(root);
  const { fault, reverse } = prepared;
  if (faults.some(({ id }) => id.toLowerCase() === fault.id.toLowerCase()))
    return {
      kind: "duplicate" as const,
      id: fault.id,
      patch: fault.patch,
      sourcePath,
    };
  mkdirSync(join(root, patchFolder), { recursive: true });
  writeFileSync(join(root, fault.patch), reverse);
  const recordFile = join(root, recordFilePath(fault.id));
  mkdirSync(dirname(recordFile), { recursive: true });
  writeFileSync(recordFile, `${JSON.stringify(fault, null, 2)}\n`);
  return { kind: "added" as const, fault };
}

export function add(root: string, argv: readonly string[]): number {
  const [sha, sourcePath, testFile, title] = argv;
  if (
    sha === undefined ||
    sourcePath === undefined ||
    testFile === undefined ||
    title === undefined
  ) {
    process.stderr.write(
      "Usage: bun run planted-fault:add <fix sha> <source path> <test file> <title>\n",
    );
    return 2;
  }
  const outcome = addPlantedFault(root, sha, sourcePath, testFile, title);
  if (outcome.kind === "unchanged") {
    process.stderr.write(
      `${outcome.short} does not change ${outcome.sourcePath}. Repair: pass a path that git diff --name-only ${outcome.short}^ ${outcome.short} lists.\n`,
    );
    return 2;
  }
  if (outcome.kind === "duplicate") {
    process.stderr.write(
      `${faultRecordsFolder} already lists ${outcome.id}. Repair: plant it again by hand, run git diff -- ${quoted(outcome.sourcePath)} > ${quoted(outcome.patch)}, then undo the planted edit; or add the new record by hand under another id.\n`,
    );
    return 2;
  }
  process.stdout.write(
    `Added ${outcome.fault.id}. Replay it: bun run fault-replay ${outcome.fault.id}\n`,
  );
  return 0;
}
