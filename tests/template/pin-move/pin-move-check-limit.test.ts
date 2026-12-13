import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { commitIn, git } from "../../support/git-fixture.ts";
import { pinMoveRepositoryFixture } from "../../support/pin-move-repository-fixture.ts";

const fixture = pinMoveRepositoryFixture();
const { installedRepository, runPinMove } = fixture;

test("stops the check at templateUpgrade.checkTimeoutSeconds from the repository's package.json and names the key in the repair", async () => {
  const repo = await installedRepository("pin-move-check-limit-");
  const manifest = JSON.parse(
    readFileSync(join(repo, "package.json"), "utf8"),
  ) as { scripts: Record<string, string>; templateUpgrade?: unknown };
  manifest.scripts.check = "sleep 30";
  manifest.templateUpgrade = { checkTimeoutSeconds: 2 };
  commitIn(repo, "give the check a 2 second limit it cannot meet", {
    "bun.lock": readFileSync(join(repo, "bun.lock"), "utf8"),
    "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
  });
  const mainBefore = git(repo, "rev-parse", "main");

  const run = await runPinMove([
    fixture.targetCommit,
    "--kernel",
    fixture.kernelRepo,
    "--repository",
    repo,
  ]);
  expect(run.exit, run.stderr).toBe(3);
  expect(run.stderr).toContain("[DOMAIN_PIN_REPOSITORY_CHECK_FAILED]");
  expect(run.stderr).toContain(
    "bun run check did not finish within 2 seconds, the check limit templateUpgrade.checkTimeoutSeconds sets in the repository's committed package.json.",
  );
  expect(run.stderr).toContain(
    "Repair: Raise templateUpgrade.checkTimeoutSeconds in package.json on main and commit it, then run bun run pin:move again.",
  );
  expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  expect(git(repo, "rev-parse", "main")).toBe(mainBefore);
}, 180_000);
