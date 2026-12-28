import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import { lateFailureWaitOffVariable } from "../../scripts/test-run.ts";
import { hunksOf } from "./patch.ts";

const preloadFiles: readonly string[] = [
  "tests/support/test-run-folder.ts",
  "generated-repository/overlay/packages/test-support/src/test-run-folder.ts",
];

export type LateFailureWaitSwitch = {
  readonly overrides: Readonly<Record<string, string>>;
  readonly release: () => void;
};

// Interface: the switch file holds a fresh token; the preload turns the late
// failure wait off only while that file exists and holds it.
export function lateFailureWaitSwitch(folder: string): LateFailureWaitSwitch {
  const token = randomBytes(16).toString("hex");
  const name = `late-failure-wait-${token}.lease`;
  const leasePath = join(folder, name);
  const written = writeRootedFile(
    folder,
    name,
    new TextEncoder().encode(token),
    {
      mode: 0o600,
      createOnly: true,
    },
  );
  if (written.kind !== "written")
    throw new Error(
      `Fault replay could not write its late failure wait switch file in ${folder} (${written.kind}).`,
    );
  return {
    overrides: { [lateFailureWaitOffVariable]: `${token}:${leasePath}` },
    release: () => {
      rmSync(leasePath, { force: true });
    },
  };
}

export function patchChangesLateFailureWait(patch: string): boolean {
  return hunksOf(patch).some((hunk) => {
    if (preloadFiles.includes(hunk.path)) return true;
    if (!hunk.path.endsWith("bunfig.toml")) return false;
    return [
      ...hunk.before,
      ...hunk.anchor,
      ...hunk.replacement,
      ...hunk.after,
    ].some(
      (line) =>
        /^\s*preload\s*=/.test(line) || line.includes("test-run-folder"),
    );
  });
}

export { lateFailureWaitOffVariable };
