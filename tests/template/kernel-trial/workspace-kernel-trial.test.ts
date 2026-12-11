import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { kernelClone, trialBase } from "../../support/kernel-sibling.ts";
import {
  kernelTrials,
  trialTimeout,
} from "../../support/kernel-trial-fixture.ts";

const folder = ownedFolders();
const { trialOf } = kernelTrials();

function field(value: unknown, ...keys: readonly string[]): unknown {
  return keys.reduce<unknown>(
    (current, key) => Reflect.get(Object(current), key),
    value,
  );
}

describe("the kernel trial's workspace layout", () => {
  test(
    "installs a Workspace repository whose Front door package is packages/front-door-package, records the lockfile that install made, and a second Workspace repository given those bytes installs them and keeps them unchanged",
    async () => {
      const work = folder("kernel-trial-");
      const repository = kernelClone(work, trialBase);
      const trial = join(work, "trial");
      const passed = await trialOf(trial, {
        repository,
        commit: trialBase,
      });
      const made = readFileSync(join(trial, "workspace-first/bun.lock"));
      const locked: unknown = Bun.JSONC.parse(made.toString("utf8"));
      expect({
        recorded: Buffer.from(passed.workspaceLockfile).equals(made),
        frozen: readFileSync(join(trial, "workspace-second/bun.lock")).equals(
          made,
        ),
        installed: existsSync(
          join(trial, "workspace-second/node_modules/agent-cli-kernel"),
        ),
        catalog: String(field(locked, "catalog", "agent-cli-kernel")).endsWith(
          `#${trialBase}`,
        ),
        frontDoor: field(
          locked,
          "workspaces",
          "packages/front-door-package",
          "name",
        ),
      }).toEqual({
        recorded: true,
        frozen: true,
        installed: true,
        catalog: true,
        frontDoor: "@repo/front-door-package",
      });
    },
    trialTimeout(1),
  );
});
