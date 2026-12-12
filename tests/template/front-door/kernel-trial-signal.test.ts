import { describe, expect, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { startChild } from "../../../scripts/process-runner.ts";
import { testRunFolderVariable } from "../../../scripts/test-run.ts";
import { boundedWait } from "../../support/bounded-wait.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { gitEnv, inherited } from "../../support/git-fixture.ts";
import { siblingKernel, trialBase } from "../../support/kernel-sibling.ts";
import {
  kernelTrials,
  trialTimeout,
} from "../../support/kernel-trial-fixture.ts";
import { spawnBounded, watchLedger } from "../../support/process.ts";
import { templateCopy } from "../../support/template-copy.ts";

const folder = ownedFolders();
const { trialEnv } = kernelTrials();

async function survivingSleep(pids: string): Promise<number | undefined> {
  if (!existsSync(pids)) return undefined;
  const pid = readFileSync(pids, "utf8").trim();
  if (pid === "") return undefined;
  const shown = await spawnBounded(["ps", "-o", "stat=,command=", "-p", pid]);
  const [stat = "", ...command] = shown.stdout.trim().split(/\s+/);
  return shown.exit === 0 &&
    !stat.startsWith("Z") &&
    command.join(" ") === "sleep 30"
    ? Number(pid)
    : undefined;
}

describe("front-door kernel-trial stop signal", () => {
  test(
    "SIGTERM kills a trial child that traps SIGTERM and removes the temporary folder",
    async () => {
      const copy = templateCopy(folder("kernel-trial-signal-copy-"));
      if (!existsSync(join(copy, "node_modules"))) {
        symlinkSync(join(ROOT, "node_modules"), join(copy, "node_modules"));
        writeFileSync(join(copy, ".git", "info", "exclude"), "node_modules\n");
      }

      const scratch = folder("kernel-trial-signal-scratch-");
      const ledger = join(scratch, "ledger");
      const pids = join(scratch, "pids");
      const tempRoot = folder("kernel-trial-signal-temp-");

      const packagePath = join(
        copy,
        "generated-repository",
        "settings",
        "package.json",
      );
      const manifest = JSON.parse(readFileSync(packagePath, "utf8")) as {
        scripts: Record<string, string>;
      };
      manifest.scripts.check = `sh -c "trap '' TERM; sleep 30 & echo \\$! > '${pids}'; echo started >> '${ledger}'; wait"`;
      writeFileSync(packagePath, `${JSON.stringify(manifest, null, 2)}\n`);

      const env = {
        ...inherited(),
        ...gitEnv,
        ...trialEnv(),
        TMPDIR: tempRoot,
        TMP: tempRoot,
        TEMP: tempRoot,
        STATE_TEST_DIR: undefined,
        [testRunFolderVariable]: undefined,
      };

      const child = startChild(
        [
          process.execPath,
          join(copy, "src/cli.ts"),
          "kernel-trial",
          trialBase,
          "--kernel",
          siblingKernel(),
        ],
        { cwd: copy, env, limitMilliseconds: trialTimeout(1) - 10_000 },
      );
      const started = watchLedger(ledger, "started", 120_000);
      try {
        const reached = await boundedWait(
          [
            started.reached.then(() => "started"),
            child.finished.then(
              (run) =>
                `${run.kind === "exited" ? `exited ${run.exitCode}` : run.stream}: ${run.stdout}${run.stderr}`,
            ),
          ],
          {
            limitMilliseconds: 120_000,
            what: "The started ledger line or the child's finish",
          },
        );
        expect(reached).toBe("started");
        expect(
          readdirSync(tempRoot).some((entry) =>
            entry.startsWith("kernel-trial-"),
          ),
        ).toBe(true);

        child.signal("SIGTERM");
        const stopped = await child.finished;
        expect(stopped).toMatchObject({ kind: "exited", exitCode: 143 });
        expect(await survivingSleep(pids)).toBeUndefined();
        expect(readdirSync(tempRoot)).toEqual([]);
      } finally {
        started.stop();
        child.stop();
        await child.finished;
        const left = await survivingSleep(pids);
        if (left !== undefined) process.kill(left, "SIGKILL");
      }
    },
    trialTimeout(1),
  );
});
