import { expect, test } from "bun:test";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();

test("the Doctor in this checkout, with the npm registry refusing connections, warns audit unavailable and stays ready", async () => {
  const ran = Bun.spawn(
    [process.execPath, join(repository, "src/cli.ts"), "doctor"],
    {
      cwd: repository,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        BUN_CONFIG_REGISTRY: "http://127.0.0.1:9",
        NO_COLOR: "1",
        XDG_STATE_HOME: folder("doctor-offline-"),
      },
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(ran.stdout).text(),
    new Response(ran.stderr).text(),
    ran.exited,
  ]);
  expect(stdout).toMatch(
    /WARN audit: audit unavailable: bun audit could not run: .*ConnectionRefused\. Repair: run bun audit in the repository root to see the error \(offline: check the connection to the npm registry\), then run bun run doctor again\./u,
  );
  expect(exitCode, `${stderr}${stdout}`).toBe(0);
}, 60_000);
