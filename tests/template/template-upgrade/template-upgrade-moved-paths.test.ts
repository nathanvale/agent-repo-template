import { expect, test } from "bun:test";
import { agentDocBlocks } from "../../../scripts/check-standards-block.ts";
import { OLD_RECORDED_HITS_FILES } from "../../../src/shared/recipe.ts";
import { templateUpgradeFileLabel } from "../../../src/shared/template-owned.ts";
import type { TemplateUpgradeRow } from "../../../src/template-upgrade/merge/merge.ts";
import {
  findMovedPathReaders,
  formatMovedPathReadersSection,
  type TemplateUpgradeMovedPathReader,
} from "../../../src/template-upgrade/moved-paths.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, initRepository } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  commitTemplateUpgradeChanges,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

interface PlanWithMovedPathReadersJson {
  readonly status: string;
  readonly movedPathReaders?: readonly TemplateUpgradeMovedPathReader[];
}

test(
  "upgrade plan lists repository script and JSON values naming moved paths, and excludes template-owned files and changesets",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "moved-path-readers-repo",
    );
    const targetCommit = commitTemplateUpgradeChanges(templateClone);

    commitIn(repo, "add stale script, json value, and changeset", {
      "scripts/replay.ts": [
        'import { copyFileSync } from "node:fs";',
        "",
        "export function copyRecordedHits(dest: string): void {",
        '  copyFileSync("fallow-health-recorded-hits.json", dest);',
        "}",
        "",
      ].join("\n"),
      "tests/planted-faults.json": `${JSON.stringify(
        {
          faults: [
            {
              id: "dead-code",
              command:
                "bunx fallow --baseline fallow-dead-code-recorded-hits.json",
            },
          ],
        },
        null,
        2,
      )}\n`,
      ".changeset/note.md": [
        "---",
        '"moved-path-readers-repo": patch',
        "---",
        "",
        "Mentioned fallow-health-recorded-hits.json in release notes.",
        "",
      ].join("\n"),
    });

    const runtime = { templateRoot: templateClone, env: templateUpgradeEnv() };
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const planText = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit],
      runtime,
    );
    expect(planText.exitCode, `${planText.stderr}${planText.stdout}`).toBe(0);
    const sectionStart = planText.stdout.indexOf(
      "Moved paths still named by repository files:",
    );
    expect(sectionStart).toBeGreaterThan(-1);
    const movedPathsSection = planText.stdout.slice(sectionStart);
    expect(movedPathsSection).toContain(
      "scripts/replay.ts:4 names fallow-health-recorded-hits.json. Repair: read the new path recorded-hits/fallow-health.json",
    );
    expect(movedPathsSection).toContain(
      "tests/planted-faults.json:5 names fallow-dead-code-recorded-hits.json. Repair: read the new path recorded-hits/fallow-dead-code.json",
    );
    expect(movedPathsSection).not.toContain(".changeset/note.md");
    expect(movedPathsSection).not.toContain(
      "scripts/check-recorded-health-sizes.ts",
    );

    const planJson = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit, "--json"],
      runtime,
    );
    expect(planJson.exitCode, `${planJson.stderr}${planJson.stdout}`).toBe(0);
    const parsed = JSON.parse(planJson.stdout) as PlanWithMovedPathReadersJson;
    expect(parsed.movedPathReaders).toEqual([
      {
        path: "scripts/replay.ts",
        line: 4,
        oldPath: "fallow-health-recorded-hits.json",
        newPath: "recorded-hits/fallow-health.json",
        repair: "read the new path recorded-hits/fallow-health.json",
      },
      {
        path: "tests/planted-faults.json",
        line: 5,
        oldPath: "fallow-dead-code-recorded-hits.json",
        newPath: "recorded-hits/fallow-dead-code.json",
        repair: "read the new path recorded-hits/fallow-dead-code.json",
      },
    ]);
  },
  processWatchdog(4),
);

test(
  "upgrade plan omits the moved-paths section when no repository file names a moved path",
  async () => {
    const { templateClone, baseCommit } = cloneTemplateAtHead(folder);
    const repo = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "clean-moved-paths-repo",
    );
    const targetCommit = commitTemplateUpgradeChanges(templateClone);

    const runtime = { templateRoot: templateClone, env: templateUpgradeEnv() };
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const planText = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit],
      runtime,
    );
    expect(planText.exitCode, `${planText.stderr}${planText.stdout}`).toBe(0);
    expect(planText.stdout).not.toContain(
      "Moved paths still named by repository files:",
    );

    const planJson = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repo, "--to", targetCommit, "--json"],
      runtime,
    );
    expect(planJson.exitCode, `${planJson.stderr}${planJson.stdout}`).toBe(0);
    const parsed = JSON.parse(planJson.stdout) as PlanWithMovedPathReadersJson;
    expect(parsed.movedPathReaders).toBeUndefined();
  },
  processWatchdog(4),
);

test("findMovedPathReaders covers every moved path in OLD_RECORDED_HITS_FILES across script, JSON, boundary, and exclusion cases", async () => {
  const expectedPairs: readonly (readonly [string, string])[] = [
    [
      "recorded-hits/fallow-dead-code.json",
      "fallow-dead-code-recorded-hits.json",
    ],
    [
      "recorded-hits/fallow-duplicates.json",
      "fallow-duplicates-recorded-hits.json",
    ],
    ["recorded-hits/fallow-health.json", "fallow-health-recorded-hits.json"],
    ["recorded-hits/file-size.json", "scripts/file-size-recorded-hits.json"],
    ["recorded-hits/eslint-suppressions.json", "eslint-suppressions.json"],
    [
      "recorded-hits/names-check.json",
      "tests/template/names-check/recorded-hits.json",
    ],
    [
      "recorded-hits/unused-terms.json",
      "tests/template/names-check/recorded-unused-terms.json",
    ],
    ["public-surface.json", "tests/template/names-check/public-surface.json"],
  ];
  expect(OLD_RECORDED_HITS_FILES.size).toBe(expectedPairs.length);

  for (const [newPath, oldPath] of expectedPairs) {
    const worktree = folder("moved-path-class-");
    initRepository(worktree);
    commitIn(worktree, "seed moved path class fixture", {
      "scripts/owner.ts": [
        "// header",
        `const source = "${oldPath}";`,
        `const relative = "./${oldPath}";`,
        `const alreadyMoved = "${newPath}";`,
        `const prefix = "custom-${oldPath}";`,
        `const suffix = "${oldPath}.bak";`,
        "",
      ].join("\n"),
      "config/custom.json": `${JSON.stringify({ command: `tool --file ${oldPath}` }, null, 2)}\n`,
      "scripts/template-owned.ts": `const legacy = "${oldPath}";\n`,
      ".changeset/release.md": `Moved ${oldPath} to ${newPath}.\n`,
    });

    const rows: readonly TemplateUpgradeRow[] = [
      { path: newPath, ownerLabel: "template", outcome: "take" },
      {
        path: "scripts/template-owned.ts",
        ownerLabel: "template",
        outcome: "untouched",
      },
    ];

    const readers = await findMovedPathReaders({
      worktree,
      rows,
      env: templateUpgradeEnv(),
    });
    expect(readers, `${oldPath} -> ${newPath}`).toEqual([
      {
        path: "config/custom.json",
        line: 2,
        oldPath,
        newPath,
        repair: `read the new path ${newPath}`,
      },
      {
        path: "scripts/owner.ts",
        line: 2,
        oldPath,
        newPath,
        repair: `read the new path ${newPath}`,
      },
      {
        path: "scripts/owner.ts",
        line: 3,
        oldPath,
        newPath,
        repair: `read the new path ${newPath}`,
      },
    ]);

    const section = formatMovedPathReadersSection(readers);
    expect(section[1]).toBe("Moved paths still named by repository files:");
    for (const reader of readers) {
      expect(section).toContain(
        `  - ${reader.path}:${reader.line} names ${reader.oldPath}. Repair: ${reader.repair}. (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/template-upgrade.md#moved-path-reader)`,
      );
    }
  }

  expect(formatMovedPathReadersSection([])).toEqual([]);
  expect(formatMovedPathReadersSection(undefined)).toEqual([]);
});

test.each(agentDocBlocks.map(({ file, block }) => [file, block]))(
  "findMovedPathReaders reports a moved path that a repository line outside the block in %s names",
  async (file, block) => {
    const newPath = "recorded-hits/fallow-health.json";
    const oldPath = "fallow-health-recorded-hits.json";
    const worktree = folder("moved-path-agent-doc-");
    initRepository(worktree);
    commitIn(worktree, "seed an agent doc with a repository line", {
      [file]: [
        "# Doc",
        "",
        `Our own rule: read ${oldPath} before triage.`,
        "",
        `<!-- BEGIN:${block} -->`,
        "- shared rule",
        `<!-- END:${block} -->`,
        "",
      ].join("\n"),
    });
    const rows: readonly TemplateUpgradeRow[] = [
      { path: newPath, ownerLabel: "template", outcome: "take" },
      {
        path: file,
        ownerLabel: templateUpgradeFileLabel(file),
        outcome: "merge",
      },
    ];
    expect(
      await findMovedPathReaders({ worktree, rows, env: templateUpgradeEnv() }),
    ).toEqual([
      {
        path: file,
        line: 3,
        oldPath,
        newPath,
        repair: `read the new path ${newPath}`,
      },
    ]);
  },
);
