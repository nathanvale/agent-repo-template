import { describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  type Finished,
  runFallowGate,
} from "../../../generated-repository/scripts/check-fallow-gate.ts";
import { gitStagedEnvironment } from "../../../scripts/git-environment.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  gitResult,
  initRepository,
} from "../../support/git-fixture.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();
const before = "tests/support/probe.ts";
const after = "packages/probe/tests/support/probe.ts";
const probe = "export function probe(): number {\n  return 42;\n}\n";
const fallowMilliseconds = 30_000;

function fallowConfig(
  ignorePatterns: readonly string[],
  entry: readonly string[] = [],
): string {
  return `${JSON.stringify({
    rules: { "weakened-tests": "error", "added-suppression": "error" },
    audit: { gate: "all" },
    ignorePatterns,
    ...(entry.length > 0 ? { entry } : {}),
  })}\n`;
}

function gateEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...gitEnv,
  };
  delete env.TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS;
  return env;
}

function fixture(withRemote = true, config = fallowConfig([before])): string {
  const root = folder("fallow-gate-entry-moves-");
  initRepository(root);
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  commitIn(root, "base", {
    ".gitignore": "node_modules\n.fallow/\n",
    "package.json": `${JSON.stringify({ name: "fixture", private: true, type: "module", main: "src/index.ts" })}\n`,
    ".fallowrc.json": config,
    "src/index.ts": "export const one = 1;\n",
    [before]: probe,
  });
  if (withRemote) git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

function stageMove(
  root: string,
  pattern: string,
  content = probe,
  config = fallowConfig([pattern]),
): void {
  mkdirSync(join(root, "packages/probe/tests/support"), { recursive: true });
  git(root, "mv", "--", before, after);
  write(root, after, content);
  write(root, ".fallowrc.json", config);
  git(root, "add", "--", after, ".fallowrc.json");
}

async function gate(root: string, args: string[] = []): Promise<Finished> {
  return await runFallowGate(args, root, () => {}, gateEnv());
}

function renameStatus(root: string): string {
  return git(root, "diff", "--cached", "-M", "--name-status");
}

describe("the Fallow gate on a moved entry", () => {
  test(
    "a staged move with its pattern moved passes",
    async () => {
      const root = fixture();
      stageMove(root, after);
      expect(renameStatus(root)).toContain(`R100\t${before}\t${after}`);
      const done = await gate(root, ["--staged"]);
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(0);
    },
    fallowMilliseconds,
  );

  test(
    "a staged move with its pattern moved passes with no origin/main",
    async () => {
      const root = fixture(false);
      stageMove(root, after);
      const done = await gate(root, ["--staged"]);
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(0);
    },
    fallowMilliseconds,
  );

  test(
    "a committed move with its pattern moved passes against the merge base",
    async () => {
      const root = fixture();
      stageMove(root, after);
      git(root, "commit", "--no-verify", "--quiet", "-m", "move the probe");
      const done = await gate(root);
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(0);
    },
    fallowMilliseconds,
  );

  test(
    "a move that also edits the file is refused and names the entry",
    async () => {
      const root = fixture();
      stageMove(root, after, `${probe}export const edited = true;\n`);
      expect(renameStatus(root)).not.toContain("R100");
      expect(renameStatus(root)).toMatch(/^R0\d\d\t/mu);
      const done = await gate(root, ["--staged"]);
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(1);
      expect(done.stdout).toContain(`ignorePatterns: + ${after}`);
    },
    fallowMilliseconds,
  );

  test(
    "a moved pattern that matches more files than before is refused and names the entry",
    async () => {
      const root = fixture();
      const wider = "packages/probe/tests/support/*.ts";
      write(root, "packages/probe/tests/support/other.ts", "export {};\n");
      git(root, "add", "--", "packages/probe/tests/support/other.ts");
      stageMove(root, wider);
      const done = await gate(root, ["--staged"]);
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(1);
      expect(done.stdout).toContain(`ignorePatterns: + ${wider}`);
    },
    fallowMilliseconds,
  );

  test(
    "an unchanged rename whose pattern becomes a folder glob is refused and names the entry",
    async () => {
      const root = fixture();
      const folderGlob = "packages/**";
      stageMove(root, folderGlob);
      expect(renameStatus(root)).toContain(`R100\t${before}\t${after}`);
      const done = await gate(root, ["--staged"]);
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(1);
      expect(done.stdout).toContain(`ignorePatterns: + ${folderGlob}`);
    },
    fallowMilliseconds,
  );

  test(
    "with no origin/main and a commit index outside the Git folder, the gate fails closed naming GIT_INDEX_FILE and a Repair",
    async () => {
      const root = fixture(false);
      stageMove(root, after);
      const outside = join(folder("fallow-gate-entry-moves-index-"), "index");
      copyFileSync(join(root, ".git/index"), outside);
      const done = await runFallowGate(["--staged"], root, () => {}, {
        ...gateEnv(),
        GIT_INDEX_FILE: outside,
      });
      const canonical = gitStagedEnvironment(root, {
        ...gateEnv(),
        GIT_INDEX_FILE: outside,
      });
      expect(canonical.kind).toBe("refused");
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(2);
      expect(done.stderr).toContain(
        canonical.kind === "refused" ? canonical.refusal : "",
      );
    },
    fallowMilliseconds,
  );

  test(
    "with origin/main and a commit index outside the Git folder, the gate fails closed instead of using the default index",
    async () => {
      const root = fixture(true);
      stageMove(root, after);
      const outside = join(folder("fallow-gate-entry-moves-index-"), "index");
      copyFileSync(join(root, ".git/index"), outside);
      const done = await runFallowGate(["--staged"], root, () => {}, {
        ...gateEnv(),
        GIT_INDEX_FILE: outside,
      });
      const canonical = gitStagedEnvironment(root, {
        ...gateEnv(),
        GIT_INDEX_FILE: outside,
      });
      expect(canonical.kind).toBe("refused");
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(2);
      expect(done.stderr).toContain(
        canonical.kind === "refused" ? canonical.refusal : "",
      );
    },
    fallowMilliseconds,
  );

  test(
    "a missing GIT_INDEX_FILE fails closed naming the path and a Repair, while a valid in-repo commit index passes",
    async () => {
      const root = fixture(false);
      stageMove(root, after);
      const missing = join(root, ".git/missing-index");
      const refused = await runFallowGate(["--staged"], root, () => {}, {
        ...gateEnv(),
        GIT_INDEX_FILE: missing,
      });
      const canonical = gitStagedEnvironment(root, {
        ...gateEnv(),
        GIT_INDEX_FILE: missing,
      });
      expect(canonical.kind).toBe("refused");
      expect(refused.code, `${refused.stderr}${refused.stdout}`).toBe(2);
      expect(refused.stderr).toContain(
        canonical.kind === "refused" ? canonical.refusal : "",
      );

      const inside = join(root, ".git/custom-index");
      copyFileSync(join(root, ".git/index"), inside);
      const passed = await runFallowGate(["--staged"], root, () => {}, {
        ...gateEnv(),
        GIT_INDEX_FILE: inside,
      });
      expect(passed.code, `${passed.stderr}${passed.stdout}`).toBe(0);
    },
    fallowMilliseconds,
  );

  test(
    "with no commits yet and a missing or out-of-repo GIT_INDEX_FILE, the gate still fails closed with a Repair",
    async () => {
      const root = folder("fallow-gate-no-head-");
      initRepository(root);
      const outside = join(folder("fallow-gate-no-head-index-"), "index");
      write(outside, "index", "");
      const outsideRun = await runFallowGate(["--staged"], root, () => {}, {
        ...gateEnv(),
        GIT_INDEX_FILE: join(outside, "index"),
      });
      expect(outsideRun.code, `${outsideRun.stderr}${outsideRun.stdout}`).toBe(
        2,
      );
      expect(outsideRun.stderr).toContain("outside the git folder");
      expect(outsideRun.stderr).toContain("Repair:");

      const missingRun = await runFallowGate(["--staged"], root, () => {}, {
        ...gateEnv(),
        GIT_INDEX_FILE: join(root, ".git/missing-index"),
      });
      expect(missingRun.code, `${missingRun.stderr}${missingRun.stdout}`).toBe(
        2,
      );
      expect(missingRun.stderr).toContain("does not exist");
      expect(missingRun.stderr).toContain("Repair:");
    },
    fallowMilliseconds,
  );

  test(
    "with no origin/main and an unmerged index, the gate fails closed on write-tree with a Repair instead of falling back to HEAD",
    async () => {
      const root = fixture(false);
      git(root, "switch", "--quiet", "-c", "side");
      commitIn(root, "side edit", {
        "src/index.ts": "export const one = 2;\n",
      });
      git(root, "switch", "--quiet", "main");
      commitIn(root, "main edit", {
        "src/index.ts": "export const one = 3;\n",
      });
      const merge = gitResult(root, "merge", "--no-commit", "side");
      expect(
        merge.exitCode,
        `${merge.stderr.toString()}${merge.stdout.toString()}`,
      ).not.toBe(0);
      const done = await gate(root, ["--staged"]);
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(2);
      expect(done.stderr).toContain("git could not write the staged tree");
      expect(done.stderr).toContain("Repair:");
    },
    fallowMilliseconds,
  );

  test(
    "a new entry with no matching rename is refused and names the entry",
    async () => {
      const root = fixture();
      const added = "src/extra.ts";
      write(root, added, "export const extra = 2;\n");
      write(root, ".fallowrc.json", fallowConfig([before, added]));
      git(root, "add", "--", added, ".fallowrc.json");
      const done = await gate(root, ["--staged"]);
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(1);
      expect(done.stdout).toContain(`ignorePatterns: + ${added}`);
    },
    fallowMilliseconds,
  );
});

describe("the Fallow gate on a moved entry point", () => {
  test(
    "a staged move with its entry pattern moved passes",
    async () => {
      const root = fixture(true, fallowConfig([], [before]));
      stageMove(root, after, probe, fallowConfig([], [after]));
      const done = await gate(root, ["--staged"]);
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(0);
    },
    fallowMilliseconds,
  );

  test(
    "a moved entry does not admit a new skip-list pattern whose text names that entry",
    async () => {
      const root = fixture(true, fallowConfig([], [before]));
      const lookalike = `entry: ${after}`;
      stageMove(root, after, probe, fallowConfig([lookalike], [after]));
      const done = await gate(root, ["--staged"]);
      expect(done.code, `${done.stderr}${done.stdout}`).toBe(1);
      expect(done.stdout).toContain(`ignorePatterns: + ${lookalike}`);
    },
    fallowMilliseconds,
  );
});
