import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { readChangesets } from "@changesets/read";
import { readBunPin } from "../../../src/toolchain/toolchain.ts";
import { bunPin } from "../../support/bun-pin.ts";
import {
  formatChangesetLines,
  type TemplateChangesetEntry,
} from "../../../src/shared/changesets.ts";
import { readTemplateUpgradeChangesets } from "../../../src/template-upgrade/changesets/changesets.ts";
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
const directBunVersion =
  /\bbun(?:@|\s+v?|-version["']?\s*:\s*["']?)(\d+\.\d+\.\d+)/gi;
const jsonObject = /\{[^{}]*\}/g;
const bunPackageManagerName = /"name"\s*:\s*"bun"/i;
const jsonVersionField = /"version"\s*:\s*"(\d+\.\d+\.\d+)"/;
const folder = ownedFolders();
const captureStream = streamWrites();
const revisionHoldingOlderSettingsChangesets =
  "56bea2ecf01aed78c21b084ed31c8cac2b55f35f";

const created: string[] = [];
afterAll(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});

function expectFormattedRepoSettingsEntry(
  entry: TemplateChangesetEntry | undefined,
): string {
  expect(entry).toBeDefined();
  if (entry === undefined) throw new Error("Expected changeset entry.");
  expect(entry.action).not.toBeNull();
  const text = entry.action ?? "";
  const planIndex = text.indexOf("bun run repo-settings --plan");
  const applyIndex = text.indexOf("bun run repo-settings --apply");
  expect(planIndex).toBeGreaterThanOrEqual(0);
  expect(applyIndex).toBeGreaterThan(planIndex);
  expect(text).toContain("admin");
  expect(formatChangesetLines([entry])).toContain(`    Action: ${text}`);
  return text;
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

function bunVersionsInActionLine(line: string): string[] {
  const found = new Set<string>();
  for (const match of line.matchAll(directBunVersion)) {
    const version = match[1];
    if (version !== undefined) found.add(version);
  }
  for (const match of line.matchAll(jsonObject)) {
    const snippet = match[0];
    if (!bunPackageManagerName.test(snippet)) continue;
    const version = jsonVersionField.exec(snippet)?.[1];
    if (version !== undefined) found.add(version);
  }
  return [...found];
}

async function changesetActionBunPinProblems(root: string): Promise<string[]> {
  const pin = readBunPin(await Bun.file(join(root, "package.json")).json());
  if (pin === undefined)
    return [
      'package.json has no toolchain pin. Repair: add "devEngines": { "packageManager": { "name": "bun", "version": "<version>", "onFail": "error" } } to package.json.',
    ];
  const changesets = await readChangesets(root);
  const problems: string[] = [];
  for (const changeset of changesets) {
    const actionLines = changeset.summary
      .split("\n")
      .filter((line) => actionLine.test(line));
    const versions = new Set(actionLines.flatMap(bunVersionsInActionLine));
    for (const version of versions) {
      if (version !== pin)
        problems.push(
          `.changeset/${changeset.id}.md Action line names Bun ${version}, and package.json pins ${pin}. Repair: update the Action line to ${pin} or drop the version number.`,
        );
    }
  }
  return problems;
}

function plantedPinRoot(
  packageJson: unknown,
  changesetPath: string,
  content: string,
): string {
  const root = plantedRoot(changesetPath, content);
  writeFileSync(join(root, "package.json"), JSON.stringify(packageJson));
  return root;
}

const minor = '---\n"bun-typescript-template": minor\n---\n\n';

test("every pending changeset Action line that names a Bun version matches the toolchain pin", async () => {
  expect(await changesetActionBunPinProblems(repoRoot)).toEqual([]);
});

const bunVersionPhrasings: readonly ((version: string) => string)[] = [
  (version) => `Install Bun ${version} before upgrading.`,
  (version) => `Install Bun v${version} before upgrading.`,
  (version) => `Run \`mise install bun@${version}\`.`,
  (version) => `Set \`bun-version: ${version}\`.`,
  (version) =>
    `Write \`"devEngines": { "packageManager": { "name": "bun", "version": "${version}", "onFail": "error" } }\`.`,
  (version) =>
    `Write \`"devEngines": { "packageManager": { "version": "${version}", "name": "bun", "onFail": "error" } }\`.`,
];

test("property: across generated semver pairs and Bun version phrasings, matching Action lines pass and drifted ones fail", async () => {
  const pairs: readonly [string, string][] = Array.from(
    { length: 6 },
    (_, index) => {
      const majorNum = 1 + Math.floor(index / 3);
      const minorNum = 2 + (index % 3);
      const patchNum = 1 + index;
      return [
        `${majorNum}.${minorNum}.${patchNum}`,
        `${majorNum}.${minorNum}.${patchNum - 1}`,
      ];
    },
  );
  for (const [pinned, drifted] of pairs) {
    for (const formatAction of bunVersionPhrasings) {
      const matching = plantedPinRoot(
        bunPin(pinned),
        ".changeset/x.md",
        `${minor}Summary.\n\nAction: ${formatAction(pinned)}\n`,
      );
      expect(await changesetActionBunPinProblems(matching)).toEqual([]);

      const mismatched = plantedPinRoot(
        bunPin(pinned),
        ".changeset/x.md",
        `${minor}Summary.\n\nAction: ${formatAction(drifted)}\n`,
      );
      expect(await changesetActionBunPinProblems(mismatched)).toEqual([
        `.changeset/x.md Action line names Bun ${drifted}, and package.json pins ${pinned}. Repair: update the Action line to ${pinned} or drop the version number.`,
      ]);
    }
  }
});

test("ignores non-Bun versions in Action lines and historical Bun versions in summary lines", async () => {
  const root = plantedPinRoot(
    bunPin("1.4.5"),
    ".changeset/x.md",
    `${minor}Bun 1.4.4 was pinned in an earlier change.\n\nAction: Upgrade turbo 2.11.13 and node 22.0.0, run \`bun install\`, and keep \`{ "name": "npm", "version": "10.0.0", "onFail": "error" }\`.\n`,
  );
  expect(await changesetActionBunPinProblems(root)).toEqual([]);
});

test("fails closed when package.json has no toolchain pin", async () => {
  const root = plantedPinRoot(
    { name: "demo", version: "0.1.0" },
    ".changeset/x.md",
    `${minor}Summary.\n\nAction: Install Bun 1.4.5.\n`,
  );
  expect(await changesetActionBunPinProblems(root)).toEqual([
    'package.json has no toolchain pin. Repair: add "devEngines": { "packageManager": { "name": "bun", "version": "<version>", "onFail": "error" } } to package.json.',
  ]);
});

const pinMoveScriptRun = /\bbun run (pin(?:[:-]\w+)*)\b/g;

function declaredScripts(packageJson: unknown): ReadonlySet<string> {
  if (typeof packageJson !== "object" || packageJson === null) return new Set();
  const scripts: unknown = Reflect.get(packageJson, "scripts");
  if (typeof scripts !== "object" || scripts === null) return new Set();
  return new Set(Object.keys(scripts));
}

async function changesetActionPinMoveScriptProblems(
  root: string,
): Promise<string[]> {
  const scripts = declaredScripts(
    await Bun.file(join(root, "package.json")).json(),
  );
  const changesets = await readChangesets(root);
  const problems: string[] = [];
  for (const changeset of changesets) {
    const actionLines = changeset.summary
      .split("\n")
      .filter((line) => actionLine.test(line));
    for (const line of actionLines) {
      for (const match of line.matchAll(pinMoveScriptRun)) {
        const script = match[1];
        if (script === undefined || scripts.has(script)) continue;
        problems.push(
          `.changeset/${changeset.id}.md Action line runs bun run ${script}, and package.json declares no ${script} script. Repair: name the Pin script package.json declares (bun run pin:plan to preview, bun run pin:move to move).`,
        );
      }
    }
  }
  return problems;
}

test("every pending changeset Action line that runs a Pin script names one package.json declares", async () => {
  expect(await changesetActionPinMoveScriptProblems(repoRoot)).toEqual([]);
});

const pinScriptPhrasings: readonly ((script: string) => string)[] = [
  (script) =>
    `Move your Pin with bun run ${script} <full kernel commit> --repository <path>.`,
  (script) => `Run \`bun run ${script}\` from a starter kit checkout.`,
  (script) => `Then run bun run ${script}.`,
];

test("property: across generated Pin scripts and phrasings, declared scripts pass and their removed hyphen spellings fail", async () => {
  const verbs = ["verify", "plan", "move", "report"] as const;
  for (const verb of verbs) {
    const declared = `pin:${verb}`;
    const removed = `pin-${verb}`;
    const packageJson = { name: "demo", scripts: { [declared]: "true" } };
    for (const formatAction of pinScriptPhrasings) {
      const admitted = plantedPinRoot(
        packageJson,
        ".changeset/x.md",
        `${minor}Summary.\n\nAction: ${formatAction(declared)}\n`,
      );
      expect(await changesetActionPinMoveScriptProblems(admitted)).toEqual([]);

      const refused = plantedPinRoot(
        packageJson,
        ".changeset/x.md",
        `${minor}Summary.\n\nAction: ${formatAction(removed)}\n`,
      );
      expect(await changesetActionPinMoveScriptProblems(refused)).toEqual([
        `.changeset/x.md Action line runs bun run ${removed}, and package.json declares no ${removed} script. Repair: name the Pin script package.json declares (bun run pin:plan to preview, bun run pin:move to move).`,
      ]);
    }
  }
});

test("ignores a removed Pin script named in a summary line and words that only start with pin", async () => {
  const root = plantedPinRoot(
    { name: "demo", scripts: { "pin:move": "true" } },
    ".changeset/x.md",
    `${minor}Added --plan to bun run pin-move.\n\nAction: Run bun run pinned-check, then bun run pin:move.\n`,
  );
  expect(await changesetActionPinMoveScriptProblems(root)).toEqual([]);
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
      expectFormattedRepoSettingsEntry(
        entries.find((item) => item.file === file),
      );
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
    expect(
      planJsonRun.exitCode,
      `${planJsonRun.stderr}${planJsonRun.stdout}`,
    ).toBe(0);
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
    expect(newEntry?.level).toBe("patch");
    const actionText = expectFormattedRepoSettingsEntry(newEntry);

    const planTextRun = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit],
      runtime,
    );
    expect(
      planTextRun.exitCode,
      `${planTextRun.stderr}${planTextRun.stdout}`,
    ).toBe(0);
    expect(planTextRun.stdout).toContain(
      "2026-12-04-repository-settings-action.md",
    );
    expect(planTextRun.stdout).toContain(`Action: ${actionText}`);
  },
  processWatchdog(4),
);
