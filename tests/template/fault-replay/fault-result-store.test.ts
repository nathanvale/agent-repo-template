import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import {
  addEditingFault,
  addNestingFault,
  faultResultStoreVariable,
  nestedVerdicts,
  resultOf,
  storeEntries,
} from "../../support/fault-result-store-fixture.ts";
import { write } from "../../support/fixture-files.ts";
import { gitOutput } from "../../support/git-fixture.ts";
import {
  createPlantedFaultFixture,
  expectNoLeftovers,
  timeout,
  verdicts,
} from "../../support/planted-fault-fixture.ts";

const { faultReplay, folder, hangLedger, repositoryWithFault } =
  createPlantedFaultFixture();

const rememberedLine = (count: number) =>
  `${count} planted faults remembered KILLED in the Fault result store, so they were not replayed. Run bun run fault-replay --fresh to replay them.`;

function storeFolder(): string {
  return join(folder("fault-result-store-"), "store");
}

const stalePatch = `--- a/src/limit.ts
+++ b/src/limit.ts
@@ -1,3 +1,2 @@
 export function limit(value: number): number {
-  if (Number.isFinite(value)) throw new TypeError("no such line");
   return value;
`;

// Platform: the step limit also bounds the worktree cleanup, and Linux git
// starts in under 1 ms, so a limit short enough to time out git itself can
// leave a worktree entry. A worktree add that hangs times out at any speed
// and leaves nothing to clean.
function gitWithHangingWorktreeAdd(): string {
  const realGit = Bun.which("git");
  if (realGit === null) throw new Error("git is not on PATH.");
  const tools = folder("fault-result-store-hung-add-");
  write(
    tools,
    "bin/git",
    `#!/bin/sh
if [ "$3" = worktree ] && [ "$4" = add ]; then
  exec sleep 20
fi
exec '${realGit}' "$@"
`,
  );
  chmodSync(join(tools, "bin/git"), 0o755);
  return join(tools, "bin");
}

function addStaleFault(root: string, record: object): void {
  write(root, "tests/planted-faults/patches/stale.patch", stalePatch);
  write(
    root,
    "tests/planted-faults/fault-records/stale.json",
    `${JSON.stringify({ ...record, id: "stale", patch: "tests/planted-faults/patches/stale.patch" }, null, 2)}\n`,
  );
  gitOutput(root, "add", "--", "tests/planted-faults");
  gitOutput(root, "commit", "--quiet", "-m", "record a stale fault");
}

describe("the Fault result store", () => {
  test(
    "FS.a a second replay of the same selection remembers each KILLED fault, replays none, prints one count line and exits 0",
    async () => {
      const { root, id } = await repositoryWithFault({});
      const store = storeFolder();
      const env = { [faultResultStoreVariable]: store };
      expect(existsSync(store)).toBe(false);

      const first = await faultReplay(root, [id], { env });
      expect(verdicts(first.lines)).toEqual([`KILLED ${id}`]);
      expect(first.exit).toBe(0);
      const [entry, ...others] = storeEntries(store);
      expect(others).toEqual([]);
      expect(entry?.id).toBe(id);
      expect(entry?.verdict).toBe("KILLED");
      expect(entry?.key).toMatch(/^[0-9a-f]{64}$/);
      expect(entry?.failing).toEqual(["L.refuses NaN"]);

      const second = await faultReplay(root, [id, "--json"], { env });
      expect(verdicts(second.lines)).toEqual([]);
      const result = resultOf(second);
      expect(result.message).toBe(rememberedLine(1));
      expect(result.result.data).toEqual({
        killed: 1,
        total: 1,
        remembered: 1,
        verdicts: [
          {
            id,
            kind: "KILLED",
            remembered: true,
            time: entry?.time,
            key: entry?.key.slice(0, 12),
          },
        ],
      });
      expect(second.exit).toBe(0);
      expect(storeEntries(store)).toEqual(entry === undefined ? [] : [entry]);
      expectNoLeftovers(root, second.temporary);
    },
    timeout,
  );

  test("FS.g data.verdicts follows the selected order when a replayed fault comes before a remembered one", async () => {
    const { root, id } = await repositoryWithFault({ again: "^L\\.refuses " });
    const store = storeFolder();
    const env = { [faultResultStoreVariable]: store };
    await faultReplay(root, [id], { env });
    const [entry] = storeEntries(store);

    const mixed = await faultReplay(
      root,
      ["--id", "again", "--id", id, "--json"],
      { env },
    );
    expect(verdicts(mixed.lines)).toEqual(["KILLED again"]);
    expect(resultOf(mixed).result.data).toEqual({
      killed: 2,
      total: 2,
      remembered: 1,
      verdicts: [
        { id: "again", kind: "KILLED" },
        {
          id,
          kind: "KILLED",
          remembered: true,
          time: entry?.time,
          key: entry?.key.slice(0, 12),
        },
      ],
    });
    expect(mixed.exit).toBe(0);
    expectNoLeftovers(root, mixed.temporary);
  }, 40_000);

  test(
    "FS.h a patch edited in the working tree mid-run is not replayed, so the stored entry describes the patch the key names",
    async () => {
      const { root, id, killed } = await repositoryWithFault({});
      const editing = addEditingFault(root, killed, stalePatch);
      const store = storeFolder();
      const env = { [faultResultStoreVariable]: store };

      const first = await faultReplay(root, ["--id", editing, "--id", id], {
        env,
      });
      expect(verdicts(first.lines)).toEqual([
        `KILLED ${editing}`,
        `KILLED ${id}`,
      ]);
      expect(first.exit).toBe(0);
      expect(
        storeEntries(store)
          .map((entry) => entry.id)
          .toSorted(),
      ).toEqual([editing, id].toSorted());

      const second = await faultReplay(root, [id], { env });
      expect(verdicts(second.lines)).toEqual([`STALE ${id}`]);
      expect(second.exit).toBe(3);
      expectNoLeftovers(root, second.temporary);

      gitOutput(root, "checkout", "--", killed.patch);
      const restored = await faultReplay(root, [id], { env });
      expect(verdicts(restored.lines)).toEqual([]);
      expect(restored.lines.join("\n")).toContain(rememberedLine(1));
      expect(restored.exit).toBe(0);
    },
    timeout,
  );

  test("FS.b SURVIVED, STALE, BROKEN and TIMEOUT write no entry, and one SURVIVED beside a remembered fault exits 3", async () => {
    const { root, id, killed } = await repositoryWithFault({
      weak: "^L\\.weak ",
      red: "^L\\.red ",
      blocks: "^L\\.blocks ",
    });
    addStaleFault(root, killed);
    const store = storeFolder();
    const hang = hangLedger();
    const env = {
      [faultResultStoreVariable]: store,
      FAULTS_LEDGER: hang.ledger,
      FAULT_REPLAY_STEP_SECONDS: "3",
    };
    const ids = [id, "weak", "red", "stale", "blocks"];

    const first = await faultReplay(
      root,
      ids.flatMap((each) => ["--id", each]),
      { env, boundMilliseconds: 30_000 },
    );
    expect(verdicts(first.lines).toSorted()).toEqual(
      [
        `KILLED ${id}`,
        "SURVIVED weak",
        "BROKEN red",
        "STALE stale",
        "TIMEOUT blocks",
      ].toSorted(),
    );
    expect(first.exit).toBe(3);
    expect(storeEntries(store).map((entry) => entry.id)).toEqual([id]);

    const second = await faultReplay(root, [id, "weak"], { env });
    expect(verdicts(second.lines)).toEqual(["SURVIVED weak"]);
    expect(second.stderr).toContain(rememberedLine(1));
    expect(second.stderr).toMatch(/ 0 of 1 planted faults KILLED in /);
    expect(second.exit).toBe(3);
    expectNoLeftovers(root, second.temporary);
  }, 60_000);

  test(
    "FS.c a failed replay under --fresh removes the fault's entry",
    async () => {
      const { root, id } = await repositoryWithFault({});
      const store = storeFolder();
      const env = { [faultResultStoreVariable]: store };
      await faultReplay(root, [id], { env });
      expect(storeEntries(store).map((entry) => entry.id)).toEqual([id]);

      const failed = await faultReplay(root, [id, "--fresh"], {
        env: {
          ...env,
          FAULT_REPLAY_STEP_SECONDS: "1",
          PATH: `${gitWithHangingWorktreeAdd()}${delimiter}${process.env.PATH}`,
        },
      });
      expect(verdicts(failed.lines)).toEqual([`TIMEOUT ${id}`]);
      expect(failed.exit).toBe(3);
      expect(storeEntries(store)).toEqual([]);
      expectNoLeftovers(root, failed.temporary);
    },
    timeout,
  );

  test(
    "FS.d --fresh replays a remembered fault and rewrites its entry",
    async () => {
      const { root, id } = await repositoryWithFault({});
      const store = storeFolder();
      const env = { [faultResultStoreVariable]: store };
      await faultReplay(root, [id], { env });
      const [before] = storeEntries(store);

      const fresh = await faultReplay(root, [id, "--fresh"], { env });
      expect(verdicts(fresh.lines)).toEqual([`KILLED ${id}`]);
      expect(fresh.stderr).not.toContain(rememberedLine(1));
      expect(fresh.exit).toBe(0);
      const [after, ...others] = storeEntries(store);
      expect(others).toEqual([]);
      expect(after?.key).toBe(before?.key ?? "");
      expect(after?.time).not.toBe(before?.time ?? "");
      expectNoLeftovers(root, fresh.temporary);
    },
    timeout,
  );

  test(
    "FS.e a nested replay inside a replayed fault's test writes nothing to the outer run's store",
    async () => {
      const { root, id, killed } = await repositoryWithFault({});
      const nesting = addNestingFault(root, killed);
      const store = storeFolder();
      const ledger = join(folder("fault-result-store-nested-"), "ledger");

      const run = await faultReplay(root, [nesting], {
        env: { [faultResultStoreVariable]: store, NESTED_LEDGER: ledger },
      });
      expect(verdicts(run.lines)).toEqual([`KILLED ${nesting}`]);
      expect(nestedVerdicts(ledger)).toEqual([`KILLED ${id}`, `KILLED ${id}`]);
      expect(run.exit).toBe(0);
      expect(storeEntries(store).map((entry) => entry.id)).toEqual([nesting]);
      expectNoLeftovers(root, run.temporary);
    },
    timeout,
  );
});
