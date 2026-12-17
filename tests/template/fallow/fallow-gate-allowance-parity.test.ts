import { describe, expect, test } from "bun:test";
import { rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  type Finished,
  runFallowGate,
} from "../../../generated-repository/scripts/check-fallow-gate.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import {
  processWatchdog,
  runOutput,
  spawnBounded,
} from "../../support/process.ts";

const repository = join(import.meta.dir, "../../..");
const gateScript = join(
  repository,
  "generated-repository/scripts/check-fallow-gate.ts",
);
const folder = ownedFolders();

function templateRecord(digit: string): string {
  return `${JSON.stringify({ templateRevision: digit.repeat(40) })}\n`;
}

function fallowConfig(ignorePatterns: readonly string[]): string {
  return `${JSON.stringify({
    rules: { "weakened-tests": "error", "added-suppression": "error" },
    audit: { gate: "all" },
    ...(ignorePatterns.length > 0 ? { ignorePatterns } : {}),
  })}\n`;
}

function cleanEnvironment(
  extra: Readonly<Record<string, string>> = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...gitEnv,
    ...extra,
  };
  if (!Object.hasOwn(extra, "TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS"))
    delete env.TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS;
  return env;
}

function baseFixture(): string {
  const root = folder("fallow-gate-allowance-parity-");
  initRepository(root);
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  commitIn(root, "base", {
    ".gitignore": "node_modules\n.fallow/\n",
    "package.json": `${JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      main: "src/index.ts",
      scripts: {
        "quality:fallow:gate": `bun --no-install ${JSON.stringify(gateScript)}`,
      },
    })}\n`,
    ".fallowrc.json": fallowConfig([]),
    ".template.json": templateRecord("1"),
    "src/index.ts": "export const one = 1;\n",
  });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

function committedUpgradeFixture(
  recordedPatterns: readonly string[] = [".turbo/**"],
  messagePatterns: readonly string[] = recordedPatterns,
): string {
  const root = baseFixture();
  const lines = messagePatterns.map(
    (pattern) => `- adds \`${pattern}\` to Fallow's skip list`,
  );
  commitIn(
    root,
    `chore(template): upgrade from 1111111 to 2222222\n\nFallow skip-list changes:\n${lines.join("\n")}\n`,
    {
      ".template.json": templateRecord("2"),
      ".fallowrc.json": fallowConfig(recordedPatterns),
    },
  );
  return root;
}

async function runGate(
  root: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<Finished> {
  return await runFallowGate(args, root, () => {}, env);
}

async function runGateScript(
  root: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ stdout: string; stderr: string; exit: number }> {
  return await spawnBounded([process.execPath, "run", "quality:fallow:gate"], {
    cwd: root,
    env,
  });
}

const combined = (done: Finished) => `${done.stderr}${done.stdout}`;

describe("Fallow gate upgrade allowance parity", () => {
  test(
    "local, staged, and child-process paths admit exactly the recorded upgrade entry",
    async () => {
      const root = committedUpgradeFixture([".turbo/**"]);
      const env = cleanEnvironment();

      const local = await runGate(root, [], env);
      expect(local.code, combined(local)).toBe(0);

      write(
        root,
        "src/index.ts",
        "const value = 1;\nexport const one = value;\n",
      );
      git(root, "add", "--", "src/index.ts");
      const staged = await runGate(root, ["--staged"], env);
      expect(staged.code, combined(staged)).toBe(0);

      const child = await runGateScript(root, env);
      expect(child.exit, runOutput(child)).toBe(0);
    },
    processWatchdog(3),
  );

  test(
    "after an upgrade commit exists, the environment variable cannot widen the allowance on any path",
    async () => {
      const root = committedUpgradeFixture([".turbo/**"]);
      commitIn(root, "add extra ignore pattern", {
        ".fallowrc.json": fallowConfig([".turbo/**", ".extra/**"]),
      });
      write(
        root,
        "src/index.ts",
        "const value = 1;\nexport const one = value;\n",
      );
      git(root, "add", "--", "src/index.ts");
      const poisonedEnv = cleanEnvironment({
        TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS: JSON.stringify([
          ".turbo/**",
          ".extra/**",
        ]),
      });

      const local = await runGate(root, [], poisonedEnv);
      expect(local.code, combined(local)).toBe(1);
      expect(local.stdout).toContain(".extra/**");

      const staged = await runGate(root, ["--staged"], poisonedEnv);
      expect(staged.code, combined(staged)).toBe(1);
      expect(staged.stdout).toContain(".extra/**");

      const child = await runGateScript(root, poisonedEnv);
      expect(child.exit, runOutput(child)).toBe(1);
      expect(child.stdout).toContain(".extra/**");
    },
    processWatchdog(3),
  );

  test(
    "a malformed TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS variable is refused and names its cause",
    async () => {
      const root = baseFixture();
      write(root, ".template.json", templateRecord("2"));
      write(root, ".fallowrc.json", fallowConfig([".turbo/**"]));

      const invalidJson = await runGate(
        root,
        [],
        cleanEnvironment({
          TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS: "{not-json",
        }),
      );
      expect(invalidJson.code, combined(invalidJson)).toBe(2);
      expect(invalidJson.stderr).toContain(
        "TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS",
      );
      expect(invalidJson.stderr).toMatch(/JSON|Unexpected/u);

      const nonArray = await runGate(
        root,
        [],
        cleanEnvironment({
          TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS: JSON.stringify({
            pattern: ".turbo/**",
          }),
        }),
      );
      expect(nonArray.code, combined(nonArray)).toBe(2);
      expect(nonArray.stderr).toContain(
        "TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS",
      );
      expect(nonArray.stderr).toContain("JSON array");
    },
    processWatchdog(2),
  );

  test(
    "a malformed .template.json at HEAD is refused and names the file and parse error",
    async () => {
      const root = baseFixture();
      commitIn(root, "corrupt template record", {
        ".template.json": "{not-valid-json\n",
      });
      const result = await runGate(root, [], cleanEnvironment());
      expect(result.code, combined(result)).toBe(2);
      expect(result.stderr).toContain(".template.json");
      expect(result.stderr).toMatch(/JSON|Unexpected/u);
    },
    processWatchdog(1),
  );

  test(
    "a commit message listing an entry its own .fallowrc.json diff does not add is refused and names the entry",
    async () => {
      const root = committedUpgradeFixture(
        [".turbo/**"],
        [".turbo/**", ".ghost/**"],
      );
      commitIn(root, "add ghost pattern later", {
        ".fallowrc.json": fallowConfig([".turbo/**", ".ghost/**"]),
      });
      const result = await runGate(root, [], cleanEnvironment());
      expect(result.code, combined(result)).toBe(2);
      expect(result.stderr).toContain(".ghost/**");
    },
    processWatchdog(1),
  );

  test(
    "on a staged upgrade whose working tree differs from the index, the index wins",
    async () => {
      const indexUpgraded = baseFixture();
      write(indexUpgraded, ".template.json", templateRecord("2"));
      write(indexUpgraded, ".fallowrc.json", fallowConfig([".turbo/**"]));
      git(indexUpgraded, "add", "--", ".template.json", ".fallowrc.json");
      write(indexUpgraded, ".template.json", templateRecord("1"));
      const upgradeEnv = cleanEnvironment({
        TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS: JSON.stringify([".turbo/**"]),
      });
      const admitted = await runGate(indexUpgraded, ["--staged"], upgradeEnv);
      expect(admitted.code, combined(admitted)).toBe(0);

      const worktreeOnly = baseFixture();
      write(worktreeOnly, ".fallowrc.json", fallowConfig([".turbo/**"]));
      git(worktreeOnly, "add", "--", ".fallowrc.json");
      write(worktreeOnly, ".template.json", templateRecord("2"));
      const refused = await runGate(worktreeOnly, ["--staged"], upgradeEnv);
      expect(refused.code, combined(refused)).toBe(1);
      expect(refused.stdout).toContain(".turbo/**");
    },
    processWatchdog(2),
  );

  test(
    "a symlinked .template.json in the working tree is refused cleanly",
    async () => {
      const root = baseFixture();
      const outsideDir = folder("fallow-gate-outside-");
      write(outsideDir, "outside.json", templateRecord("2"));
      rmSync(join(root, ".template.json"));
      symlinkSync(
        join(outsideDir, "outside.json"),
        join(root, ".template.json"),
      );
      const result = await runGate(root, [], cleanEnvironment());
      expect(result.code, combined(result)).toBe(2);
      expect(result.stderr).toContain(".template.json");
      expect(result.stderr).toContain("symbolic link");
    },
    processWatchdog(1),
  );

  test(
    "a stacked uncommitted upgrade unions the environment variable with already-committed upgrade patterns",
    async () => {
      const root = committedUpgradeFixture([".turbo/**"]);
      write(root, ".template.json", templateRecord("3"));
      write(root, ".fallowrc.json", fallowConfig([".turbo/**", ".cache/**"]));
      const upgradeEnv = cleanEnvironment({
        TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS: JSON.stringify([".cache/**"]),
      });
      const local = await runGate(root, [], upgradeEnv);
      expect(local.code, combined(local)).toBe(0);

      git(root, "add", "--", ".template.json", ".fallowrc.json");
      const staged = await runGate(root, ["--staged"], upgradeEnv);
      expect(staged.code, combined(staged)).toBe(0);
    },
    processWatchdog(2),
  );

  test(
    "a follow-up commit that touches .template.json without changing templateRevision cannot spoof an upgrade allowance",
    async () => {
      const root = committedUpgradeFixture([".turbo/**"]);
      commitIn(
        root,
        "chore: spoof follow-up upgrade\n\nFallow skip-list changes:\n- adds `.spoof/**` to Fallow's skip list\n",
        {
          ".template.json": `${JSON.stringify({ templateRevision: "2".repeat(40), note: "same revision" })}\n`,
          ".fallowrc.json": fallowConfig([".turbo/**", ".spoof/**"]),
        },
      );
      const result = await runGate(root, [], cleanEnvironment());
      expect(result.code, combined(result)).toBe(1);
      expect(result.stdout).toContain(".spoof/**");
    },
    processWatchdog(1),
  );
});
