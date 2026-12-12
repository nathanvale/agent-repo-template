import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  addNestingFault,
  faultResultStoreVariable,
  nestedVerdicts,
} from "../../support/fault-result-store-fixture.ts";
import { write } from "../../support/fixture-files.ts";
import { gitEnv, inherited } from "../../support/git-fixture.ts";
import { createPlantedFaultFixture } from "../../support/planted-fault-fixture.ts";

const { folder, repositoryWithFault } = createPlantedFaultFixture();
const repository = join(import.meta.dir, "../../..");
const plainRunBound = 40_000;

const inProcessReplay = `import { expect, test } from "bun:test";
import { runPlantedFaultReplay } from ${JSON.stringify(join(repository, "src/planted-faults/planted-faults.ts"))};

test("replays the nesting fault in process, passing no store", async () => {
  const outcome = await runPlantedFaultReplay(
    process.env.FIXTURE_ROOT ?? "",
    ["nests"],
    process.env,
  );
  expect(outcome.kind === "done" ? outcome.verdicts : outcome).toEqual([
    { id: "nests", kind: "KILLED" },
  ]);
}, 30_000);
`;

async function plainBunTest(
  specimen: string,
  env: Readonly<Record<string, string | undefined>>,
) {
  const child = Bun.spawn([process.execPath, "test", "./replay.test.ts"], {
    cwd: specimen,
    env: Object.fromEntries(
      Object.entries(env).filter(([, value]) => value !== undefined),
    ),
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  });
  const bound = setTimeout(
    () => process.kill(-child.pid, "SIGKILL"),
    plainRunBound,
  );
  try {
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { stdout, stderr, exit };
  } finally {
    clearTimeout(bound);
  }
}

describe("the Fault result store under plain bun test", () => {
  test(
    "FS.f a fault-replay test passing no store leaves the cache folder empty, through a child started with Bun.spawn and no env",
    async () => {
      const { root, id, killed } = await repositoryWithFault({});
      addNestingFault(root, killed);
      const cache = folder("fault-result-store-cache-");
      const ledger = join(folder("fault-result-store-nested-"), "ledger");
      const specimen = folder("fault-result-store-specimen-");
      write(
        specimen,
        "bunfig.toml",
        `[install]\nauto = "disable"\n\n[test]\npreload = [${JSON.stringify(join(repository, "tests/support/test-run-folder.ts"))}]\n`,
      );
      write(specimen, "replay.test.ts", inProcessReplay);
      const temporary = join(specimen, "tmp");
      mkdirSync(temporary);

      const run = await plainBunTest(specimen, {
        ...inherited(),
        ...gitEnv,
        [faultResultStoreVariable]: undefined,
        TEST_RUN_FOLDER: undefined,
        TEST_RUN_PID: undefined,
        npm_lifecycle_event: undefined,
        XDG_CACHE_HOME: cache,
        BUN_INSTALL_CACHE_DIR: folder("fault-result-store-bun-"),
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
        TMPDIR: temporary,
        FIXTURE_ROOT: root,
        NESTED_LEDGER: ledger,
      });

      expect(`${run.stdout}${run.stderr}`).toContain(" 1 pass");
      expect(run.exit).toBe(0);
      expect(nestedVerdicts(ledger)).toEqual([`KILLED ${id}`, `KILLED ${id}`]);
      expect(readdirSync(cache)).toEqual([]);
    },
    plainRunBound + 5_000,
  );
});
