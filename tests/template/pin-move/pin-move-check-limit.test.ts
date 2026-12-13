import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { commitIn, git, gitOutput } from "../../support/git-fixture.ts";
import { pinMoveRepositoryFixture } from "../../support/pin-move-repository-fixture.ts";

const fixture = pinMoveRepositoryFixture();
const { freshRepository, installedRepository, runPinMove } = fixture;

function stateStoreFiles(): ReadonlyMap<string, string> {
  const root = fixture.pinMoveEnv(fixture.remoteBin).XDG_STATE_HOME ?? "";
  const files = new Map<string, string>();
  if (!existsSync(root)) return files;
  for (const entry of readdirSync(root, {
    recursive: true,
    encoding: "utf8",
  })) {
    const path = join(root, entry);
    if (entry.split("/").includes("state") && statSync(path).isFile())
      files.set(entry, readFileSync(path, "utf8"));
  }
  return files;
}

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

test("refuses a check limit that is not a positive integer before its first write", async () => {
  const repo = freshRepository("pin-move-check-limit-invalid-");
  const manifest = JSON.parse(
    readFileSync(join(repo, "package.json"), "utf8"),
  ) as { templateUpgrade?: unknown };
  manifest.templateUpgrade = { checkTimeoutSeconds: 0 };
  commitIn(repo, "set a check limit of 0 seconds", {
    "package.json": `${JSON.stringify(manifest, null, 2)}\n`,
  });
  const mainBefore = git(repo, "rev-parse", "main");
  const stateBefore = stateStoreFiles();

  const run = await runPinMove([
    fixture.targetCommit,
    "--kernel",
    fixture.kernelRepo,
    "--repository",
    repo,
  ]);
  expect(run.exit, run.stderr).not.toBe(0);
  expect(stateStoreFiles()).toEqual(stateBefore);
  expect(run.stderr).toContain("[DOMAIN_PIN_REPOSITORY_INVALID]");
  expect(run.stderr).toContain(
    "HEAD:package.json templateUpgrade.checkTimeoutSeconds (0) must be a positive integer in ",
  );
  expect(run.stderr).toContain(
    "set templateUpgrade.checkTimeoutSeconds to a positive integer (1 to 2147483) in package.json, or remove it to use the default 900 seconds, and commit it, then run bun run pin:move again.",
  );
  expect(git(repo, "rev-parse", "main")).toBe(mainBefore);
  expect(gitOutput(repo, "branch", "--list", "pin-move/*")).toBe("");
  expect(
    gitOutput(repo, "status", "--porcelain", "--untracked-files=all"),
  ).toBe("");
}, 120_000);

test("stops a slow regenerate at templateUpgrade.checkTimeoutSeconds and names the key in the repair", async () => {
  const repo = await installedRepository("pin-move-regenerate-limit-");
  const manifest = JSON.parse(
    readFileSync(join(repo, "package.json"), "utf8"),
  ) as { scripts: Record<string, string>; templateUpgrade?: unknown };
  manifest.scripts.regenerate = "sleep 30";
  manifest.scripts.check = "true";
  manifest.templateUpgrade = { checkTimeoutSeconds: 1 };
  commitIn(repo, "give regenerate a 1 second limit it cannot meet", {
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
    "bun run regenerate did not finish within 1 second, the check limit templateUpgrade.checkTimeoutSeconds sets in the repository's committed package.json.",
  );
  expect(run.stderr).toContain(
    "Repair: Raise templateUpgrade.checkTimeoutSeconds in package.json on main and commit it, then run bun run pin:move again.",
  );
  expect(git(repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  expect(git(repo, "rev-parse", "main")).toBe(mainBefore);
}, 180_000);
