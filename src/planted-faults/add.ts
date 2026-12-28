import { basename } from "node:path";
import { gitOrThrow } from "./git.ts";
import { patchChangesLateFailureWait } from "./late-failure-wait.ts";
import { type Fault, parseFault, patchFolder } from "./records.ts";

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
      ...(patchChangesLateFailureWait(reverse)
        ? { keepLateFailureWait: true }
        : {}),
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
