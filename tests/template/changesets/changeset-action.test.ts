import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readChangesets } from "@changesets/read";
import {
  formatChangesetLines,
  readTemplateUpgradeChangesets,
  type TemplateChangesetEntry,
} from "../../../src/template-upgrade-changesets.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const repoRoot = resolve(import.meta.dir, "../../..");
const actionLine = /^Action: \S/;
const folder = ownedFolders();
const captureStream = streamWrites();
const revisionHoldingOlderSettingsChangesets =
  "56bea2ecf01aed78c21b084ed31c8cac2b55f35f";

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function expectRepoSettingsAction(action: string | null): void {
  expect(action).not.toBeNull();
  const text = action ?? "";
  const planIndex = text.indexOf("bun run repo-settings --plan");
  const applyIndex = text.indexOf("bun run repo-settings --apply");
  expect(planIndex).toBeGreaterThanOrEqual(0);
  expect(applyIndex).toBeGreaterThan(planIndex);
  expect(text).toContain("admin");
}

async function majorChangesetsLackingAction(root: string): Promise<string[]> {
  const changesets = await readChangesets(root);
  return changesets
    .filter((changeset) =>
      changeset.releases.some((release) => release.type === "major"),
    )
    .filter(
      (changeset) =>
        !changeset.summary
          .split("\n")
          .slice(1)
          .some((line) => actionLine.test(line)),
    )
    .map((changeset) => changeset.id);
}

function plantedRoot(changesetPath: string, content: string): string {
  const root = testFolder("changeset-action-");
  created.push(root);
  mkdirSync(join(root, ".changeset"));
  writeFileSync(join(root, ".changeset/README.md"), "# Changesets\n");
  mkdirSync(dirname(join(root, changesetPath)), { recursive: true });
  writeFileSync(join(root, changesetPath), content);
  return root;
}

const major = '---\n"bun-typescript-template": major\n---\n\n';

test.each([
  ["a major with no Action line", ".changeset/x.md", `${major}Removed x.\n`],
  [
    "a major whose only Action line is its first line",
    ".changeset/x.md",
    `${major}Action: use y.\n`,
  ],
  [
    "a major with a bold Action label",
    ".changeset/x.md",
    `${major}Removed x.\n\n**Action:** use y.\n`,
  ],
  [
    "a major in pre/ with no Action line",
    ".changeset/pre/x.md",
    `${major}Removed x.\n`,
  ],
])("refuses %s", async (_case, changesetPath, content) => {
  const root = plantedRoot(changesetPath, content);
  expect(await majorChangesetsLackingAction(root)).toEqual([
    changesetPath.replace(/^\.changeset\//, "").replace(/\.md$/, ""),
  ]);
});

test.each([
  [
    "a major with an Action line after its summary",
    ".changeset/x.md",
    `${major}Removed x.\n\nAction: use y.\n`,
  ],
  [
    "a major in pre/ with an Action line after its summary",
    ".changeset/pre/x.md",
    `${major}Removed x.\n\nAction: use y.\n`,
  ],
  [
    "a minor with no Action line",
    ".changeset/x.md",
    '---\n"bun-typescript-template": minor\n---\n\nAdded x.\n',
  ],
  ["an empty changeset", ".changeset/x.md", "---\n---\n\n"],
])("admits %s", async (_case, changesetPath, content) => {
  const root = plantedRoot(changesetPath, content);
  expect(await majorChangesetsLackingAction(root)).toEqual([]);
});

test("every major changeset in this repository names the reader's action", async () => {
  expect(await majorChangesetsLackingAction(repoRoot)).toEqual([]);
});

test(
  "generated changeset-action test stays Biome-formatted after substituting a 42-character repository name",
  async () => {
    const root = testFolder("changeset-action-format-");
    created.push(root);
    initRepository(root);
    writeFileSync(join(root, ".gitignore"), "");
    const source = readFileSync(
      join(
        repoRoot,
        "generated-repository/application/tests/changeset-action.test.ts",
      ),
      "utf8",
    );
    const substituted = source.replaceAll(
      "__REPOSITORY_NAME__",
      "changesets-bootstrap-formatting-review-app",
    );
    const target = join(root, "changeset-action.test.ts");
    writeFileSync(
      join(root, "biome.json"),
      readFileSync(
        join(repoRoot, "generated-repository/settings/biome.json"),
        "utf8",
      ),
    );
    writeFileSync(target, substituted);
    const biome = join(repoRoot, "node_modules/.bin/biome");
    const run = await spawnBounded(
      [biome, "format", "changeset-action.test.ts"],
      { cwd: root, processGroup: true },
    );
    expect(run.exit).toBe(0);
    expect(run.stderr).not.toContain("Formatter would have printed");
  },
  processWatchdog(1),
);

test(
  "repository-settings and squash-governance changesets print the repo-settings Action line through formatChangesetLines",
  () => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const firstSettingsCommit = git(
      templateClone,
      "rev-list",
      "--reverse",
      targetCommit,
      "--",
      ".changeset/2026-12-03-repository-settings.md",
    ).split("\n")[0];
    expect(firstSettingsCommit).toBeTruthy();
    const beforeSettingsCommit = git(
      templateClone,
      "rev-parse",
      `${firstSettingsCommit}^`,
    );

    const entries = readTemplateUpgradeChangesets(
      templateClone,
      beforeSettingsCommit,
      targetCommit,
      gitEnv,
    );

    for (const file of [
      "2026-12-03-repository-settings.md",
      "2026-12-04-squash-governance.md",
    ]) {
      const entry = entries.find((item) => item.file === file);
      expect(entry).toBeDefined();
      expectRepoSettingsAction(entry?.action ?? null);
      const formatted = formatChangesetLines(
        entry === undefined ? [] : [entry],
      );
      expect(formatted).toContain(`    Action: ${entry?.action ?? ""}`);
    }
  },
  processWatchdog(2),
);

test("property: Action lines are printed only for changesets added after base across levels and line endings", () => {
  const levels = ["major", "minor", "patch"] as const;
  const lineEndings = ["\n", "\r\n"] as const;

  for (const level of levels) {
    for (const eol of lineEndings) {
      const repo = folder(`changeset-action-prop-${level}-`);
      initRepository(repo);
      const existingFile = `2026-12-03-existing-${level}.md`;
      const addedFile = `2026-12-04-added-${level}.md`;
      const actionText = `Run bun run repo-settings --plan then --apply (${level}).`;
      const base = commitIn(repo, "base with existing changeset", {
        ".changeset/README.md": "# Changesets\n",
        [`.changeset/${existingFile}`]: [
          "---",
          `"bun-typescript-template": ${level}`,
          "---",
          "",
          `Existing ${level} summary.`,
          "",
        ].join(eol),
      }).sha;

      const target = commitIn(repo, "edit existing and add new changeset", {
        [`.changeset/${existingFile}`]: [
          "---",
          `"bun-typescript-template": ${level}`,
          "---",
          "",
          `Existing ${level} summary.`,
          "",
          `Action: ${actionText}`,
          "",
        ].join(eol),
        [`.changeset/${addedFile}`]: [
          "---",
          `"bun-typescript-template": ${level}`,
          "---",
          "",
          `Added ${level} summary.`,
          "",
          `Action: ${actionText}`,
          "",
        ].join(eol),
      }).sha;

      const entries = readTemplateUpgradeChangesets(repo, base, target, gitEnv);
      expect(entries.map((item) => item.file)).toEqual([addedFile]);
      expect(entries[0]?.action).toBe(actionText);

      const formatted = formatChangesetLines(entries);
      expect(formatted).toContain(`  - Added ${level} summary. (${addedFile})`);
      expect(formatted).toContain(`    Action: ${actionText}`);
      expect(formatted.join("\n")).not.toContain(existingFile);
    }
  }
});

test(
  "upgrade from a revision that already holds both older changesets still prints the repo-settings Action line through the new changeset",
  async () => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      revisionHoldingOlderSettingsChangesets,
      "repo-settings-action-upgrade",
    );
    const runtime = {
      templateRoot: templateClone,
      env: templateUpgradeEnv(),
    };
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const planJsonRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit, "--json"],
      runtime,
    );
    expect(planJsonRun.exitCode).toBe(0);
    const planJson = JSON.parse(planJsonRun.stdout) as {
      readonly changesets?: readonly TemplateChangesetEntry[];
    };
    const changesets = planJson.changesets ?? [];
    const files = changesets.map((entry) => entry.file);
    expect(files).not.toContain("2026-12-03-repository-settings.md");
    expect(files).not.toContain("2026-12-04-squash-governance.md");

    const newEntry = changesets.find(
      (entry) => entry.file === "2026-12-04-repository-settings-action.md",
    );
    expect(newEntry).toBeDefined();
    expect(newEntry?.level).toBe("patch");
    expectRepoSettingsAction(newEntry?.action ?? null);
    expect(
      formatChangesetLines(newEntry === undefined ? [] : [newEntry]),
    ).toContain(`    Action: ${newEntry?.action ?? ""}`);

    const planTextRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit],
      runtime,
    );
    expect(planTextRun.exitCode).toBe(0);
    expect(planTextRun.stdout).toContain(
      "2026-12-04-repository-settings-action.md",
    );
    expect(planTextRun.stdout).toContain(`Action: ${newEntry?.action ?? ""}`);
  },
  processWatchdog(4),
);
