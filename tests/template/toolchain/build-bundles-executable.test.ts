import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  readFileSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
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
const shebang = "#!/usr/bin/env -S bun --no-env-file";
const runnable = "tools/greeting/dist/run.mjs";
const bunHead = ["// @bun", stamp];
const executableHead = [shebang, ...bunHead];
const rebuild =
  "Repair: run bun install --frozen-lockfile, then bun run build:bundles.";
const shapeRefusal = `build-bundles: package.json "bundles" is not an object from output .mjs paths to entry .ts paths, or to { "entry": <entry .ts path> } with optional "executable": true or false, each path relative to the repository root. Repair: write it as { "<folder>/dist/<name>.mjs": "<folder>/src/<name>.ts" }, or { "<folder>/dist/<name>.mjs": { "entry": "<folder>/src/<name>.ts", "executable": true } } for a bundle that runs by its own path, then run this script again. (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/build-bundles.md)\n`;

function head(root: string, output: string): string[] {
  return readFileSync(join(root, output), "utf8").split("\n").slice(0, 3);
}

function permissions(root: string, output: string): number {
  return statSync(join(root, output)).mode & 0o777;
}

function setBundles(root: string, value: unknown): void {
  const path = join(root, "package.json");
  const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(
    path,
    `${JSON.stringify({ ...Object(manifest), bundles: value }, null, 2)}\n`,
  );
}

async function builtExecutable(): Promise<string> {
  const root = bundleRepository(folder("bundles-"), {
    bundles: { [runnable]: { entry: bundleEntry, executable: true } },
  });
  expect((await runScript(root, "build:bundles")).exit).toBe(0);
  return root;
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
      const outputs = forms.map(
        (_, index) => `tools/form${index}/dist/cli.mjs`,
      );
      const root = bundleRepository(folder("bundles-"), {
        bundles: Object.fromEntries(
          forms.map(([, value], index): [string, unknown] => [
            outputs[index] ?? "",
            value,
          ]),
        ),
      });
      expect(await runScript(root, "build:bundles")).toEqual({
        exit: 0,
        stdout: `Built 4 bundles; rewrote ${outputs.map((output) => `${output} (missing)`).join(", ")}.\n`,
        stderr: "",
      });
      const seen = forms.map(([label], index) => ({
        label,
        head: head(root, outputs[index] ?? "").slice(0, 2),
        mode: permissions(root, outputs[index] ?? "") & 0o100,
      }));
      expect(seen).toEqual(
        forms.map(([label, , executable]) => ({
          label,
          head: executable ? [shebang, "// @bun"] : bunHead,
          mode: executable ? 0o100 : 0,
        })),
      );
      expect(permissions(root, outputs[3] ?? "")).toBe(0o755);
      expect(await runScript(root, "check:bundles")).toEqual({
        exit: 0,
        stdout: "Verified 4 bundles up to date.\n",
        stderr: "",
      });
    },
    processWatchdog(4),
  );

  test(
    "an executable bundle runs by its own path with one shebang, even when its entry has its own, and ignores a .env in the working folder",
    async () => {
      const entry = "tools/greeting/src/run.ts";
      const root = bundleRepository(folder("bundles-"), {
        bundles: { [runnable]: { entry, executable: true } },
      });
      writeFileSync(
        join(root, entry),
        `#!/usr/bin/env node\n${readFileSync(join(root, bundleEntry), "utf8")}`,
      );
      writeFileSync(join(root, ".env"), "XDG_STATE_HOME=/from-dotenv\n");
      expect((await runScript(root, "build:bundles")).exit).toBe(0);
      expect(head(root, runnable)).toEqual(executableHead);
      const ran = await spawnBounded([join(root, runnable)], {
        cwd: root,
        env: { PATH: process.env.PATH },
        processGroup: true,
      });
      expect(ran).toEqual({
        exit: 0,
        stdout: "Hello, bundle. none\n",
        stderr: "",
      });
    },
    processWatchdog(3),
  );

  test(
    "a plain bundle keeps a mode it was given, and turning it executable rewrites it with the shebang",
    async () => {
      const root = bundleRepository(folder("bundles-"), {
        bundles: { [runnable]: bundleEntry },
      });
      expect((await runScript(root, "build:bundles")).exit).toBe(0);
      chmodSync(join(root, runnable), 0o755);
      expect(await runScript(root, "check:bundles")).toEqual({
        exit: 0,
        stdout: "Verified 1 bundle up to date.\n",
        stderr: "",
      });
      expect(head(root, runnable)[0]).toBe("// @bun");
      setBundles(root, {
        [runnable]: { entry: bundleEntry, executable: true },
      });
      expect(await runScript(root, "build:bundles")).toEqual({
        exit: 0,
        stdout: `Built 1 bundle; rewrote ${runnable}.\n`,
        stderr: "",
      });
      expect({
        head: head(root, runnable),
        mode: permissions(root, runnable),
      }).toEqual({ head: executableHead, mode: 0o755 });
    },
    processWatchdog(3),
  );

  test(
    "build:bundles restores a lost mode alone, leaving the bytes and modified time as they were",
    async () => {
      const root = await builtExecutable();
      const path = join(root, runnable);
      chmodSync(path, 0o644);
      const past = new Date("2026-01-01T00:00:00Z");
      utimesSync(path, past, past);
      const written = readFileSync(path);
      expect(await runScript(root, "build:bundles")).toEqual({
        exit: 0,
        stdout: `Built 1 bundle; rewrote ${runnable} (not executable).\n`,
        stderr: "",
      });
      expect({
        mode: permissions(root, runnable),
        same: readFileSync(path).equals(written),
        modified: statSync(path).mtime.getTime(),
      }).toEqual({ mode: 0o755, same: true, modified: past.getTime() });
    },
    processWatchdog(2),
  );

  test(
    "check:bundles refuses bundle_stale for an executable bundle whose owner cannot run it, passes one the owner can, and changes nothing",
    async () => {
      const root = await builtExecutable();
      const path = join(root, runnable);
      const written = readFileSync(path);
      chmodSync(path, 0o744);
      expect((await runScript(root, "check:bundles")).exit).toBe(0);
      for (const mode of [0o644, 0o655]) {
        chmodSync(path, mode);
        expect({ mode, run: await runScript(root, "check:bundles") }).toEqual({
          mode,
          run: {
            exit: 1,
            stdout: "",
            stderr: `bundle_stale: Stale bundles: ${runnable} (not executable).\n${rebuild}\n`,
          },
        });
        expect({
          mode: permissions(root, runnable),
          same: readFileSync(path).equals(written),
        }).toEqual({ mode, same: true });
      }
    },
    processWatchdog(4),
  );

  test(
    "refuses an executable that is null with the whole entry shape message, and writes nothing",
    async () => {
      const root = bundleRepository(folder("bundles-"), {
        bundles: { [runnable]: { entry: bundleEntry, executable: null } },
      });
      expect(await runScript(root, "build:bundles")).toEqual({
        exit: 2,
        stdout: "",
        stderr: shapeRefusal,
      });
      expect(statSync(join(root, runnable), { throwIfNoEntry: false })).toBe(
        undefined,
      );
    },
    processWatchdog(2),
  );
});
