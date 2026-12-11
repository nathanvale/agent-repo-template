import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { CliError, decodeUtf8Strict } from "../shared/cli-error.ts";
import type { Layout } from "../shared/layout.ts";
import { kernelLockfilePathOf, workspaceLockfileOf } from "../shared/recipe.ts";
import { lstatIfPresent } from "./destination.ts";

export type KernelLockfileRequest = "committed" | "none" | Uint8Array;

async function committedLockfile(
  templateRoot: string,
  layout: Layout,
): Promise<Uint8Array> {
  const committed = kernelLockfilePathOf(layout);
  const path = join(templateRoot, committed);
  if ((await lstatIfPresent(path))?.isFile() !== true)
    throw new CliError(
      "kernel_lockfile_missing",
      `the template has no kernel lockfile at ${committed}`,
      "run bun run pin:move with the pinned commit to write it, then run Bootstrap again",
      1,
      false,
    );
  return new Uint8Array(await readFile(path));
}

export async function kernelLockfileFor(
  templateRoot: string,
  request: KernelLockfileRequest,
  layout: Layout,
): Promise<Uint8Array | undefined> {
  if (request === "none") return undefined;
  const lockfile =
    request === "committed"
      ? await committedLockfile(templateRoot, layout)
      : request.slice();
  return layout.kind === "workspace"
    ? new TextEncoder().encode(
        workspaceLockfileOf(
          decodeUtf8Strict(lockfile, kernelLockfilePathOf(layout)),
          layout.frontDoorPackage,
        ),
      )
    : lockfile;
}
