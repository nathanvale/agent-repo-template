import { describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import {
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

async function bootstrapRepository(): Promise<string> {
  const destination = join(temporaryRoot(), "repo");
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/source",
      "--json",
    ),
    "bootstrap agent lint format repository",
  );
  requireSuccess(
    await runIn(destination, ["install", "--frozen-lockfile"], {}),
    "install agent lint format repository",
  );
  initRepository(destination);
  const paths = git(
    destination,
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  )
    .split("\0")
    .filter((path) => path !== "");
  git(destination, "add", "--", ...paths);
  git(destination, "commit", "--no-verify", "--quiet", "-m", "base");
  git(destination, "config", "core.hooksPath", ".githooks");
  return destination;
}

describe("a bootstrapped repository's agent lint, format, Markdown and commit hook outputs", () => {
  test(
    "prints one-line ESLint, Markdown and concise Biome findings, fixes dashes while leaving bare fences, parses formatted workflow YAML, and checks staged copies in pre-commit",
    async () => {
      const destination = await bootstrapRepository();

      const agents = await readFile(join(destination, "AGENTS.md"), "utf8");
      expect(agents).toContain(
        "- Apply safe lint fixes: `bunx eslint . --fix --fix-type layout,suggestion` (never `problem` fixes); preview with `--fix-dry-run -f json`.",
      );

      const workflowPath = join(destination, ".github/workflows/ci.yml");
      const workflow = await readFile(workflowPath, "utf8");
      const formattedYaml = Bun.spawnSync(
        [
          join(destination, "node_modules/.bin/biome"),
          "format",
          "--stdin-file-path=.github/workflows/ci.yml",
        ],
        {
          cwd: destination,
          stdin: new TextEncoder().encode(workflow),
          stdout: "pipe",
          stderr: "pipe",
        },
      );
      expect(
        formattedYaml.exitCode,
        `${formattedYaml.stderr.toString()}${formattedYaml.stdout.toString()}`,
      ).toBe(0);
      expect(Bun.YAML.parse(formattedYaml.stdout.toString())).not.toBeNull();

      const docPath = join(destination, "notes.md");
      await writeFile(
        docPath,
        "# Notes\n\nOne \u2014 two.\n\n```\nplain()\n```\n",
      );
      const mdFail = await runIn(destination, ["run", "lint:md"], gitEnv);
      expect(mdFail.exitCode, `${mdFail.stderr}${mdFail.stdout}`).toBe(1);
      expect(mdFail.stdout).toContain("[MD088]");
      expect(mdFail.stdout).toContain("[MD040]");

      const mdFix = await runIn(destination, ["run", "lint:md:fix"], gitEnv);
      expect(mdFix.exitCode, `${mdFix.stderr}${mdFix.stdout}`).toBe(1);
      const afterMdFix = await readFile(docPath, "utf8");
      expect(afterMdFix).toContain("One - two.");
      expect(afterMdFix).toContain("\n```\nplain()\n```\n");
      await writeFile(docPath, "# Notes\n\nOne - two.\n");

      const badFormatPath = join(destination, "tsconfig.json");
      const originalTsconfig = await readFile(badFormatPath, "utf8");
      await writeFile(badFormatPath, '{"extends":"./tsconfig.base.json"}\n');
      const formatFail = await runIn(
        destination,
        ["run", "format:check"],
        gitEnv,
      );
      expect(
        formatFail.exitCode,
        `${formatFail.stderr}${formatFail.stdout}`,
      ).toBe(1);
      expect(formatFail.stdout + formatFail.stderr).toContain("tsconfig.json");

      git(destination, "add", "--", "tsconfig.json");
      await writeFile(badFormatPath, originalTsconfig);
      const partialCommit = await spawnBounded(
        ["git", "commit", "-m", "partial"],
        { cwd: destination, env: { ...inherited(), ...gitEnv } },
      );
      expect(partialCommit.exit).toBe(1);
      expect(partialCommit.stderr).toContain(
        "Some staged files also have unstaged edits, so the hook will not rewrite them",
      );
      expect(await readFile(badFormatPath, "utf8")).toBe(originalTsconfig);

      git(destination, "add", "--", "tsconfig.json");
      const plantedTs = join(destination, "src/commands.ts");
      const originalCommands = await readFile(plantedTs, "utf8");
      await writeFile(plantedTs, `// planted comment\n${originalCommands}`);
      const lintFail = await runIn(destination, ["run", "lint"], gitEnv);
      expect(lintFail.exitCode, `${lintFail.stderr}${lintFail.stdout}`).toBe(1);
      const lintLines = lintFail.stdout.trim().split("\n");
      expect(lintLines, lintFail.stdout).toHaveLength(1);
      expect(lintLines[0]).toContain("repository/no-comments");
      expect(lintLines[0]).toContain(
        "(https://github.com/nathanvale/agent-repo-template/blob/main/config/rule-docs/no-comments.md)",
      );
    },
    processWatchdog(5),
  );
});
