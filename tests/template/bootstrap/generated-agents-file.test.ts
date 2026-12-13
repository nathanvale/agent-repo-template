import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  ROOT,
  bootstrapCliFixture,
  invokeIn,
  listFiles,
  runCommand,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { git, gitEnv, inherited } from "../../support/git-fixture.ts";
import { generatedCheckBound, processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

const layouts = [
  { name: "one-package", options: [] },
  { name: "Workspace", options: ["--front-door-package", "packages/demo"] },
] as const;

const firstCommitSteps = [
  "git init -b main",
  "bun install --frozen-lockfile",
  "git ls-files --others --exclude-standard -z | xargs -0 git add --",
  'git commit -m "chore: generate the repository from the template"',
] as const;

const upgradeSteps = [
  "bun run upgrade plan --repository PATH",
  "bun run upgrade apply --repository PATH",
] as const;

const fenced = (lines: readonly string[]) =>
  ["```sh", ...lines, "```"].join("\n");

async function bootstrapped(layout: (typeof layouts)[number]): Promise<string> {
  const destination = join(temporaryRoot(), "repo");
  const result = await invokeIn(ROOT, process.env, [
    "--destination",
    destination,
    "--source-packet",
    "https://example.test/packets/x.md",
    ...layout.options,
    "--json",
  ]);
  expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  return destination;
}

describe.each(layouts)("a generated $name repository", (layout) => {
  test(
    "has a CLAUDE.md that loads its AGENTS.md",
    async () => {
      const destination = await bootstrapped(layout);
      expect(await readFile(join(destination, "CLAUDE.md"), "utf8")).toBe(
        "@AGENTS.md\n",
      );
      expect(existsSync(join(destination, "AGENTS.md"))).toBe(true);
    },
    processWatchdog(1),
  );

  test(
    "has a README whose steps run git init before the install, in the order AGENTS.md gives, and say the .claude/skills links are committed",
    async () => {
      const destination = await bootstrapped(layout);
      const lineOrder = async (file: string) => {
        const lines = (await readFile(join(destination, file), "utf8")).split(
          "\n",
        );
        const init = lines.indexOf("git init -b main");
        const install = lines.indexOf("bun install --frozen-lockfile");
        return {
          present: init >= 0 && install >= 0,
          initFirst: init < install,
        };
      };
      const readme = await readFile(join(destination, "README.md"), "utf8");
      expect({
        readme: await lineOrder("README.md"),
        agents: await lineOrder("AGENTS.md"),
        namesLinks: readme.includes("`.claude/skills/` links"),
        pointsToFirstCommit: readme.includes('"First commit" in `AGENTS.md`'),
      }).toEqual({
        readme: { present: true, initFirst: true },
        agents: { present: true, initFirst: true },
        namesLinks: true,
        pointsToFirstCommit: true,
      });
    },
    processWatchdog(1),
  );

  test(
    "says what .template.json is for and names Template upgrade commands that the upgrade's own help lists",
    async () => {
      const destination = await bootstrapped(layout);
      const agents = await readFile(join(destination, "AGENTS.md"), "utf8");
      expect(agents).toContain("## Template upgrades");
      expect(agents).toContain("`.template.json` is this repository's stamp");
      expect(agents).toContain(fenced(upgradeSteps));
      expect(agents).toContain("`docs/template-upgrade.md`");
      expect(existsSync(join(ROOT, "docs/template-upgrade.md"))).toBe(true);
      const help = await runIn(ROOT, ["run", "upgrade", "--help"], {});
      const usage = help.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("bun run upgrade "));
      expect(usage.length).toBeGreaterThan(0);
      expect(
        upgradeSteps.filter(
          (step) => !usage.some((line) => line.startsWith(`${step} `)),
        ),
      ).toEqual([]);
      expect(agents).toContain(
        "`bun run pin:move <kernel commit> --repository PATH`",
      );
      const pinHelp = await runIn(ROOT, ["run", "pin:move", "--help"], {});
      expect(pinHelp.stdout).toContain("  --repository <string");
    },
    processWatchdog(3),
  );

  test(
    "names first-commit steps that, run as written, commit every path Bootstrap wrote through the commit hook",
    async () => {
      const destination = await bootstrapped(layout);
      const agents = await readFile(join(destination, "AGENTS.md"), "utf8");
      expect(agents).toContain(fenced(firstCommitSteps));
      const written = await listFiles(destination);
      expect(written).toContain(".claude/skills/verify-cli");
      expect(written).toContain("bun.lock");
      const ran = await runCommand(
        destination,
        ["sh", "-c", firstCommitSteps.join(" && ")],
        { ...inherited(), ...gitEnv },
        generatedCheckBound,
      );
      const output = ran.stdout + ran.stderr;
      expect({
        exitCode: ran.exitCode,
        hookRan: output.includes("scripts/check-names.ts --staged"),
        output,
      }).toMatchObject({ exitCode: 0, hookRan: true });
      expect(git(destination, "config", "core.hooksPath")).toBe(".githooks");
      expect(git(destination, "ls-files").split("\n").sort()).toEqual(written);
      expect(git(destination, "status", "--porcelain")).toBe("");
    },
    processWatchdog(2, 1),
  );
});
