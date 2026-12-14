import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { upgradeRoutesBlockName } from "../../../scripts/check-standards-block.ts";
import {
  endMarker,
  markedBlockOf,
  startBlockMarker,
} from "../../../scripts/marked-block.ts";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade/template-upgrade.ts";
import {
  ROOT,
  bootstrapCliFixture,
  invokeIn,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();
const folder = ownedFolders();

test(
  "Bootstrap wraps Template upgrades in the upgrade-routes Marked block while leaving First commit outside, and Template upgrade carries the block onto existing repositories",
  async () => {
    const destination = join(temporaryRoot(), "upgrade-routes-repo");
    const bootstrapped = await invokeIn(ROOT, process.env, [
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/packets/upgrade-routes.md",
      "--json",
    ]);
    expect(
      { exitCode: bootstrapped.exitCode, stderr: bootstrapped.stderr },
      bootstrapped.stderr,
    ).toEqual({ exitCode: 0, stderr: "" });

    const generatedAgents = readFileSync(
      join(destination, "AGENTS.md"),
      "utf8",
    );
    const upgradeBlock = markedBlockOf(generatedAgents, upgradeRoutesBlockName);
    expect(upgradeBlock).toContain("## Template upgrades");
    expect(upgradeBlock).not.toContain("## First commit");
    expect(generatedAgents).toContain("## First commit");

    const checked = await runIn(
      destination,
      ["run", "--silent", "check:standards-block"],
      {},
    );
    expect(checked, `${checked.stderr}${checked.stdout}`).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: "",
    });

    const oldUnmarkedUpgrade = [
      "## Template upgrades",
      "",
      "Old unmarked upgrade paragraph one.",
      "",
      "```sh",
      "bun run upgrade plan --repository PATH",
      "```",
      "",
      "Old unmarked upgrade closing line.",
    ].join("\n");
    const existingCheckBlock = [
      startBlockMarker("agent-repo-template-check-routes"),
      "",
      "## Check routes",
      "",
      "- Types only: `bun check --no-script`.",
      "",
      endMarker("agent-repo-template-check-routes"),
    ].join("\n");

    const oldAgents = `# Repository commands\n\n${oldUnmarkedUpgrade}\n\n${existingCheckBlock}\n`;
    const oursAgents = `# Repository commands\n\nOwn repo note.\n\n${oldUnmarkedUpgrade}\n\n${existingCheckBlock}\n`;
    const newAgents = `# Repository commands\n\n${upgradeBlock}\n\n${existingCheckBlock}\n`;

    const oldDir = folder("upgrade-routes-old-");
    const newDir = folder("upgrade-routes-new-");
    const oursDir = folder("upgrade-routes-ours-");
    write(oldDir, "AGENTS.md", oldAgents);
    write(newDir, "AGENTS.md", newAgents);
    write(oursDir, "AGENTS.md", oursAgents);

    const rows = await mergeTemplateUpgradeTrees(
      { oldFolder: oldDir, newFolder: newDir, targetFolder: oursDir },
      { kind: "one-package" },
    );
    const row = rows.find(({ path }) => path === "AGENTS.md");
    expect(row?.outcome).toBe("merge");

    const upgradedAgents = readFileSync(join(oursDir, "AGENTS.md"), "utf8");
    expect(markedBlockOf(upgradedAgents, upgradeRoutesBlockName)).toBe(
      upgradeBlock,
    );
    expect(upgradedAgents).toContain("Own repo note.");
    expect(upgradedAgents).not.toContain("Old unmarked upgrade paragraph one.");
    expect(upgradedAgents).not.toContain("Old unmarked upgrade closing line.");
    expect(upgradedAgents.match(/^## Template upgrades$/gm)?.length ?? 0).toBe(
      1,
    );
  },
  processWatchdog(4),
);
