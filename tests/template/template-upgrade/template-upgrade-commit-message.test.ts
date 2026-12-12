import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { templateUpgradeCommitCommand } from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders, writeExecutable } from "../../support/fixture-files.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  applyNoCheckJsonArgs,
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

const awkwardCharacters = [..."ab/._-*{}[]' \"$`;&|\\!#~"];

function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}

function awkwardWord(random: () => number): string {
  const length = 1 + Math.floor(random() * 12);
  return Array.from(
    { length },
    () => awkwardCharacters[Math.floor(random() * awkwardCharacters.length)],
  ).join("");
}

test("the commit command hands every generated pattern list and path to git unchanged", () => {
  const root = folder("commit-command-quoting-");
  const ledger = join(root, "ledger.json");
  writeExecutable(
    root,
    "git",
    `exec bun -e 'await Bun.write(process.argv[1], JSON.stringify({ args: process.argv.slice(2), patterns: process.env.TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS ?? null }))' ${JSON.stringify(ledger)} "$@"`,
  );
  const random = seededRandom(417);
  for (let round = 0; round < 40; round += 1) {
    const patterns = Array.from({ length: Math.floor(random() * 4) }, () =>
      awkwardWord(random),
    );
    const worktree = join(root, awkwardWord(random));
    const messageFile = join(root, awkwardWord(random), "message");
    const command = templateUpgradeCommitCommand(
      worktree,
      messageFile,
      patterns,
    );
    const ran = Bun.spawnSync(["sh", "-c", command], {
      env: { ...process.env, PATH: `${root}:${process.env.PATH ?? ""}` },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 10_000,
      killSignal: "SIGKILL",
    });
    expect(ran.exitedDueToTimeout, command).toBe(false);
    expect(
      ran.exitCode,
      `${command}\n${ran.stderr.toString()}${ran.stdout.toString()}`,
    ).toBe(0);
    const seen = JSON.parse(readFileSync(ledger, "utf8")) as {
      args: string[];
      patterns: string | null;
    };
    expect(seen.args).toEqual(["-C", worktree, "commit", "-F", messageFile]);
    expect(seen.patterns === null ? [] : JSON.parse(seen.patterns)).toEqual(
      patterns,
    );
    expect(command.includes("TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS=")).toBe(
      patterns.length > 0,
    );
  }
});

async function conflictedUpgrade(addsSkipListEntry: boolean) {
  const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
  const repository = await bootstrapGeneratedRepository(
    folder,
    templateClone,
    baseCommit,
    "commit-message-upgrade-repo",
  );
  const sharedTest = "tests/pointer-skills.test.ts";
  commitIn(repository, "owner edits a template test", {
    [sharedTest]: `${readFileSync(join(repository, sharedTest), "utf8")}// owner line\n`,
  });
  const fallowPath = join(
    templateClone,
    "generated-repository/settings/.fallowrc.json",
  );
  if (addsSkipListEntry)
    writeFileSync(
      fallowPath,
      readFileSync(fallowPath, "utf8").replace(
        '    "scripts/process-runner.ts",',
        '    "scripts/process-runner.ts",\n    ".turbo/**",',
      ),
    );
  const templateTest = join(
    templateClone,
    "generated-repository/application",
    sharedTest,
  );
  writeFileSync(
    templateTest,
    `${readFileSync(templateTest, "utf8")}// template line\n`,
  );
  git(templateClone, "add", "--", "generated-repository");
  git(templateClone, "commit", "--quiet", "-m", "skip .turbo/** and edit");
  const targetCommit = git(templateClone, "rev-parse", "HEAD");
  return { templateClone, baseCommit, targetCommit, repository };
}

test(
  "apply that stops on a conflict keeps the full commit message for a hand commit and names the recorded-hit refresh",
  async () => {
    const setup = await conflictedUpgrade(true);
    const runtime = {
      templateRoot: setup.templateClone,
      env: templateUpgradeEnv(),
    };
    const textOut = captureStream(process.stdout);
    const textErr = captureStream(process.stderr);
    const stopped = await invokeTemplateUpgradeMain(
      textOut,
      textErr,
      ["apply", "--repository", setup.repository, "--to", setup.targetCommit],
      runtime,
    );
    expect(stopped.exitCode, `${stopped.stderr}${stopped.stdout}`).toBe(2);

    const jsonOut = captureStream(process.stdout);
    const jsonErr = captureStream(process.stderr);
    const again = await invokeTemplateUpgradeMain(
      jsonOut,
      jsonErr,
      applyNoCheckJsonArgs(setup.repository, setup.targetCommit),
      runtime,
    );
    expect(again.exitCode, `${again.stderr}${again.stdout}`).toBe(2);
    const payload = JSON.parse(again.stdout) as {
      status: string;
      worktree: string;
      changesets: unknown[];
      commitMessageFile?: string;
      commitCommand?: string;
      recordedHitsCommand?: string;
    };
    expect(payload.status).toBe("conflicts");
    expect(payload.changesets).toEqual([]);
    const messageFile = payload.commitMessageFile;
    if (messageFile === undefined) throw new Error(again.stdout);
    expect(messageFile).toBe(
      git(
        payload.worktree,
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "template-upgrade-commit-message",
      ),
    );
    expect(readFileSync(messageFile, "utf8")).toBe(
      `Upgrade template ${setup.baseCommit.slice(0, 7)} to ${setup.targetCommit.slice(0, 7)}\n\nFallow skip list changes:\n- adds \`.turbo/**\` to Fallow's skip list\n`,
    );
    expect(payload.commitCommand).toBe(
      `TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS='[".turbo/**"]' git -C ${payload.worktree} commit -F ${messageFile}`,
    );
    expect(payload.recordedHitsCommand).toBe(
      "bun install && bun run quality:fallow:record-hits",
    );
    expect(stopped.stdout).toMatch(
      /^ {2}TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS='\[".turbo\/\*\*"\]' git -C \S+ commit -F \S+\/template-upgrade-commit-message$/mu,
    );
    expect(stopped.stdout).toContain(
      "bun install && bun run quality:fallow:record-hits",
    );
    expect(
      git(
        payload.worktree,
        "status",
        "--porcelain=v1",
        "--untracked-files=all",
      ).includes("commit-message"),
    ).toBe(false);
  },
  processWatchdog(180_000),
);

test(
  "apply that stops on a conflict with no Fallow change names a plain commit and no recorded-hit refresh",
  async () => {
    const setup = await conflictedUpgrade(false);
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const stopped = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      applyNoCheckJsonArgs(setup.repository, setup.targetCommit),
      { templateRoot: setup.templateClone, env: templateUpgradeEnv() },
    );
    expect(stopped.exitCode, `${stopped.stderr}${stopped.stdout}`).toBe(2);
    const payload = JSON.parse(stopped.stdout) as {
      worktree: string;
      commitMessageFile: string;
      commitCommand: string;
      recordedHitsCommand?: string;
    };
    expect(payload.commitCommand).toBe(
      `git -C ${payload.worktree} commit -F ${payload.commitMessageFile}`,
    );
    expect(readFileSync(payload.commitMessageFile, "utf8")).toBe(
      `Upgrade template ${setup.baseCommit.slice(0, 7)} to ${setup.targetCommit.slice(0, 7)}\n`,
    );
    expect(payload.recordedHitsCommand).toBeUndefined();
  },
  processWatchdog(180_000),
);

test(
  "apply that stops on a package.json conflict still names the recorded-hit refresh when Fallow settings change",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "package-conflict-upgrade-repo",
    );
    const pruneCheck =
      '"quality:fallow:prune-check": "node_modules/.bin/fallow baselines prune --check --format json --quiet"';
    const ownerPackage = readFileSync(join(repository, "package.json"), "utf8");
    expect(ownerPackage).toContain(pruneCheck);
    commitIn(repository, "owner edits the prune check", {
      "package.json": ownerPackage.replace(
        pruneCheck,
        pruneCheck.replace("--quiet", "--quiet --owner"),
      ),
    });
    const settings = join(templateClone, "generated-repository/settings");
    const fallowPath = join(settings, ".fallowrc.json");
    writeFileSync(
      fallowPath,
      readFileSync(fallowPath, "utf8").replace(
        '    "scripts/process-runner.ts",',
        '    "scripts/process-runner.ts",\n    ".turbo/**",',
      ),
    );
    const packagePath = join(settings, "package.json");
    writeFileSync(
      packagePath,
      readFileSync(packagePath, "utf8").replace(
        pruneCheck,
        pruneCheck.replace("--quiet", "--quiet --template"),
      ),
    );
    git(templateClone, "add", "--", "generated-repository");
    git(templateClone, "commit", "--quiet", "-m", "skip .turbo/** and edit");
    const targetCommit = git(templateClone, "rev-parse", "HEAD");

    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const stopped = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      applyNoCheckJsonArgs(repository, targetCommit),
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    expect(stopped.exitCode, `${stopped.stderr}${stopped.stdout}`).toBe(2);
    const payload = JSON.parse(stopped.stdout) as {
      conflicts: string[];
      recordedHitsCommand?: string;
    };
    expect(payload.conflicts).toContain("package.json");
    expect(payload.recordedHitsCommand).toBe(
      "bun install && bun run quality:fallow:record-hits",
    );
  },
  processWatchdog(180_000),
);
