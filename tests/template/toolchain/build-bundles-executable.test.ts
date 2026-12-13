import { describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  bundleEntry,
  bundleRepository,
  pinnedCommit,
  runScript,
} from "../../support/bundles-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();
const stamp = `// bundle: agent-cli-kernel@${pinnedCommit}`;
const shebang = "#!/usr/bin/env bun";
const runnable = "tools/greeting/dist/run.mjs";
const bunHead = ["// @bun", stamp];

function head(root: string, output: string): string[] {
  return readFileSync(join(root, output), "utf8").split("\n").slice(0, 3);
}

function permissions(root: string, output: string): number {
  return statSync(join(root, output)).mode & 0o777;
}

describe("executable bundles", () => {
  test(
    "every listed form builds to a shebang and mode 755 exactly when executable is true, and check:bundles passes",
    async () => {
      const forms: ReadonlyArray<readonly [string, unknown, boolean]> = [
        ["string", bundleEntry, false],
        ["entry only", { entry: bundleEntry }, false],
        ["executable false", { entry: bundleEntry, executable: false }, false],
        ["executable true", { entry: bundleEntry, executable: true }, true],
      ];
      const bundles = Object.fromEntries(
        forms.map(([, value], index) => [
          `tools/form${index}/dist/cli.mjs`,
          value,
        ]),
      );
      const root = bundleRepository(folder("bundles-"), { bundles });
      const built = await runScript(root, "build:bundles");
      expect({ exit: built.exit, stderr: built.stderr }).toEqual({
        exit: 0,
        stderr: "",
      });
      const seen = forms.map(([label], index) => {
        const output = `tools/form${index}/dist/cli.mjs`;
        return {
          label,
          head: head(root, output),
          ownerRuns: (permissions(root, output) & 0o100) !== 0,
        };
      });
      expect(seen).toEqual(
        forms.map(([label, , executable]) => ({
          label,
          head: executable
            ? [shebang, ...bunHead]
            : [...bunHead, expect.any(String)],
          ownerRuns: executable,
        })),
      );
      expect(permissions(root, "tools/form3/dist/cli.mjs")).toBe(0o755);
      expect(await runScript(root, "check:bundles")).toEqual({
        exit: 0,
        stdout: "Verified 4 bundles up to date.\n",
        stderr: "",
      });
    },
    processWatchdog(4),
  );

  test(
    "an executable bundle runs by its own path, with no runner named",
    async () => {
      const root = bundleRepository(folder("bundles-"), {
        bundles: { [runnable]: { entry: bundleEntry, executable: true } },
      });
      expect((await runScript(root, "build:bundles")).exit).toBe(0);
      const ran = await spawnBounded([join(root, runnable)], {
        cwd: root,
        env: { PATH: process.env.PATH, XDG_STATE_HOME: "/state" },
        processGroup: true,
      });
      expect(ran).toEqual({
        exit: 0,
        stdout: "Hello, bundle. /state\n",
        stderr: "",
      });
    },
    processWatchdog(3),
  );

  test(
    "a bundle the old builder left without its shebang is rewritten with it, and a lost mode alone is restored without rewriting the bytes",
    async () => {
      const root = bundleRepository(folder("bundles-"), {
        bundles: { [runnable]: bundleEntry },
      });
      expect((await runScript(root, "build:bundles")).exit).toBe(0);
      const path = join(root, runnable);
      chmodSync(path, 0o755);
      const manifest = join(root, "package.json");
      writeFileSync(
        manifest,
        readFileSync(manifest, "utf8").replace(
          `"${runnable}": "${bundleEntry}"`,
          `"${runnable}": { "entry": "${bundleEntry}", "executable": true }`,
        ),
      );
      expect(await runScript(root, "build:bundles")).toEqual({
        exit: 0,
        stdout: `Built 1 bundle; rewrote ${runnable}.\n`,
        stderr: "",
      });
      expect(head(root, runnable)[0]).toBe(shebang);
      const written = readFileSync(path);
      chmodSync(path, 0o644);
      expect(await runScript(root, "build:bundles")).toEqual({
        exit: 0,
        stdout: `Built 1 bundle; rewrote ${runnable} (not executable).\n`,
        stderr: "",
      });
      expect({
        mode: permissions(root, runnable),
        same: readFileSync(path).equals(written),
      }).toEqual({ mode: 0o755, same: true });
    },
    processWatchdog(4),
  );

  test(
    "check:bundles refuses bundle_stale for an executable bundle that lost its mode, and changes nothing",
    async () => {
      const root = bundleRepository(folder("bundles-"), {
        bundles: { [runnable]: { entry: bundleEntry, executable: true } },
      });
      expect((await runScript(root, "build:bundles")).exit).toBe(0);
      const path = join(root, runnable);
      chmodSync(path, 0o644);
      const written = readFileSync(path);
      const stale = await runScript(root, "check:bundles");
      expect({ exit: stale.exit, stdout: stale.stdout }).toEqual({
        exit: 1,
        stdout: "",
      });
      expect(stale.stderr).toBe(
        `bundle_stale: Stale bundles: ${runnable} (not executable).\nRepair: run bun install --frozen-lockfile, then bun run build:bundles.\n`,
      );
      expect({
        mode: permissions(root, runnable),
        same: readFileSync(path).equals(written),
      }).toEqual({ mode: 0o644, same: true });
    },
    processWatchdog(3),
  );
});
