import { describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mergeTemplateUpgradeJson } from "../../../src/template-upgrade/template-upgrade.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  blobEntry,
  checkTemplateOwned,
  generatedRepositories,
  jsonAt,
  ownedPathsOf,
  read,
} from "../../support/template-owned-fixture.ts";

const repository = generatedRepositories();
const templateOwned = "scripts/check-gated-paths.ts";
const otherTemplateOwned = "config/test-rules.mjs";
const hatchLine = 'add a line "Template-owned edit: <reason>"';

function upgradeCommit(
  repo: string,
  rendered: Readonly<Record<string, string>>,
  written: Readonly<Record<string, string>> = rendered,
): void {
  const stamp = jsonAt(repo, ".template.json");
  const surface = jsonAt(repo, "public-surface.json");
  const owned = ownedPathsOf(surface);
  for (const [path, text] of Object.entries(rendered)) {
    writeFileSync(join(repo, path), text);
    owned[path] = blobEntry(repo, path);
  }
  surface.templateOwnedPaths = owned;
  commitIn(repo, "chore: upgrade the template", {
    ...written,
    ".template.json": `${JSON.stringify({ ...stamp, templateRevision: "f".repeat(40) }, null, 2)}\n`,
    "public-surface.json": `${JSON.stringify(surface, null, 2)}\n`,
  });
}

describe("Bootstrap records the template-owned files", () => {
  test.each([
    {
      layout: "one-package",
      owned: [templateOwned, "tests/entry-files.test.ts"],
      notOwned: ["src/commands.ts", "src/cli.ts", "tests/cli.test.ts"],
    },
    {
      layout: "workspace",
      owned: [templateOwned, "packages/test-support/src/test-run.ts"],
      notOwned: [
        "packages/demo/src/commands.ts",
        "packages/demo/src/cli.ts",
        "packages/demo/tests/cli.test.ts",
        "packages/demo/package.json",
      ],
    },
  ])(
    "in a $layout repository public-surface.json maps each template-owned file to its Git mode and abbreviated blob id, and leaves out repository, shared, generated and repository-edited files",
    ({ layout, owned, notOwned }) => {
      const repo = repository(layout);
      const recorded = ownedPathsOf(jsonAt(repo, "public-surface.json"));
      const tree = new Map(
        git(repo, "ls-files", "-s")
          .split("\n")
          .map((line) => {
            const [mode = "", blob = "", , path = ""] = line.split(/\s+/);
            return [path, `${mode} ${blob.slice(0, 12)}`] as const;
          }),
      );
      expect(
        Object.entries(recorded).filter(
          ([path, entry]) => tree.get(path) !== entry,
        ),
      ).toEqual([]);
      expect(owned.filter((path) => !Object.hasOwn(recorded, path))).toEqual(
        [],
      );
      expect(Object.keys(recorded)).toContain(".githooks/pre-commit");
      expect(recorded[".githooks/pre-commit"]?.startsWith("100755 ")).toBe(
        true,
      );
      expect(
        [
          ...notOwned,
          "README.md",
          "package.json",
          "AGENTS.md",
          ".github/workflows/ci.yml",
          ".template.json",
          "bun.lock",
          "GLOSSARY.md",
          "CODING_STANDARDS.md",
          "mise.lock",
          "recorded-hits/fallow-dead-code.json",
          "public-surface.json",
        ].filter((path) => Object.hasOwn(recorded, path)),
      ).toEqual([]);
    },
  );
});

describe("a generated repository's template-owned file check", () => {
  test(
    "a hand edit to a template-owned file is refused, naming the file, the upstream repair and the changeset escape line",
    async () => {
      const repo = repository();
      commitIn(repo, "fix: patch the gate locally", {
        [templateOwned]: `${read(repo, templateOwned)}\nexport const local = 1;\n`,
      });
      const checked = await checkTemplateOwned(repo);
      expect(checked.exit, checked.stderr).toBe(1);
      expect(checked.stderr).toStartWith(
        `${templateOwned} is template-owned and this branch changes, renames or deletes it, or removes its templateOwnedPaths entry, by hand.\n`,
      );
      expect(checked.stderr).toContain(
        "Repair: make the fix upstream in the template",
      );
      expect(checked.stderr).toContain(hatchLine);
    },
    processWatchdog(2),
  );

  test(
    "a branch that only removes a file's entry from templateOwnedPaths, leaving the file unchanged, is refused naming that file, so no later hand edit to it can go unjudged",
    async () => {
      const repo = repository();
      const surface = jsonAt(repo, "public-surface.json");
      surface.templateOwnedPaths = Object.fromEntries(
        Object.entries(ownedPathsOf(surface)).filter(
          ([path]) => path !== templateOwned,
        ),
      );
      commitIn(repo, "chore: drop an owned entry", {
        "public-surface.json": `${JSON.stringify(surface, null, 2)}\n`,
      });
      const dropped = await checkTemplateOwned(repo);
      expect(dropped.exit, dropped.stderr).toBe(1);
      expect(dropped.stderr).toStartWith(
        `${templateOwned} is template-owned and this branch changes, renames or deletes it, or removes its templateOwnedPaths entry, by hand.\n`,
      );
      expect(dropped.stderr).toContain(
        "(for a removed templateOwnedPaths entry, put back only that entry, copied from git show origin/main:public-surface.json)",
      );
      expect(dropped.stderr).toContain(hatchLine);
    },
    processWatchdog(2),
  );

  test(
    "a Template upgrade that removes a file's entry from templateOwnedPaths, leaving the file unchanged, passes",
    async () => {
      const repo = repository();
      const stamp = jsonAt(repo, ".template.json");
      const surface = jsonAt(repo, "public-surface.json");
      surface.templateOwnedPaths = Object.fromEntries(
        Object.entries(ownedPathsOf(surface)).filter(
          ([path]) => path !== templateOwned,
        ),
      );
      commitIn(repo, "chore: upgrade the template", {
        ".template.json": `${JSON.stringify({ ...stamp, templateRevision: "f".repeat(40) }, null, 2)}\n`,
        "public-surface.json": `${JSON.stringify(surface, null, 2)}\n`,
      });
      expect(await checkTemplateOwned(repo)).toEqual({ exit: 0, stderr: "" });
    },
    processWatchdog(2),
  );

  test(
    "a mode change alone to a template-owned file is refused",
    async () => {
      const repo = repository();
      chmodSync(join(repo, templateOwned), 0o755);
      git(repo, "add", "--", templateOwned);
      git(repo, "commit", "--quiet", "--no-verify", "-m", "chore: mode");
      const checked = await checkTemplateOwned(repo);
      expect([checked.exit, checked.stderr.split("\n")[0]]).toEqual([
        1,
        `${templateOwned} is template-owned and this branch changes, renames or deletes it, or removes its templateOwnedPaths entry, by hand.`,
      ]);
    },
    processWatchdog(2),
  );

  test(
    "hand edits to a repository-owned file, a shared file and a repository-edited file pass",
    async () => {
      const repo = repository();
      commitIn(repo, "feat: a command and a dependency", {
        "src/commands.ts": `${read(repo, "src/commands.ts")}\nexport const added = 1;\n`,
        "package.json": read(repo, "package.json").replace(
          '"private": true',
          '"private": true,\n  "description": "edited"',
        ),
        "GLOSSARY.md": `${read(repo, "GLOSSARY.md")}\n**Widget**:\nA term.\n`,
      });
      expect(await checkTemplateOwned(repo)).toEqual({ exit: 0, stderr: "" });
    },
    processWatchdog(2),
  );

  test(
    "a Template upgrade pull request passes, and so does a conflict resolution that leaves the rendered content",
    async () => {
      const upgraded = repository();
      upgradeCommit(upgraded, {
        [templateOwned]: `${read(upgraded, templateOwned)}\nexport const next = 1;\n`,
      });
      const resolved = repository();
      const rendered = `${read(resolved, templateOwned)}\nexport const next = 1;\n`;
      upgradeCommit(
        resolved,
        { [templateOwned]: rendered },
        {
          [templateOwned]: `<<<<<<< ours\nlocal\n=======\n${rendered}>>>>>>> template\n`,
        },
      );
      commitIn(resolved, "fix: resolve the upgrade conflict", {
        [templateOwned]: rendered,
      });
      expect([
        await checkTemplateOwned(upgraded),
        await checkTemplateOwned(resolved),
      ]).toEqual([
        { exit: 0, stderr: "" },
        { exit: 0, stderr: "" },
      ]);
    },
    processWatchdog(4),
  );

  test(
    "an upgrade pull request with a separate hand commit to a template-owned file is refused naming that file, and so is a hand edit on top of an upgraded file",
    async () => {
      const beside = repository();
      upgradeCommit(beside, {
        [templateOwned]: `${read(beside, templateOwned)}\nexport const next = 1;\n`,
      });
      commitIn(beside, "fix: a local tweak", {
        [otherTemplateOwned]: `${read(beside, otherTemplateOwned)}\n// local\n`,
      });
      const onTop = repository();
      const rendered = `${read(onTop, templateOwned)}\nexport const next = 1;\n`;
      upgradeCommit(onTop, { [templateOwned]: rendered });
      commitIn(onTop, "fix: a local tweak", {
        [templateOwned]: `${rendered}export const local = 1;\n`,
      });
      const [besideChecked, onTopChecked] = [
        await checkTemplateOwned(beside),
        await checkTemplateOwned(onTop),
      ];
      expect([
        besideChecked.exit,
        besideChecked.stderr.split("\n")[0],
        onTopChecked.exit,
        onTopChecked.stderr.split("\n")[0],
      ]).toEqual([
        1,
        `${otherTemplateOwned} is template-owned and this branch changes, renames or deletes it, or removes its templateOwnedPaths entry, by hand.`,
        1,
        `${templateOwned} is template-owned and this branch changes it to something other than what the template renders at its new .template.json templateRevision.`,
      ]);
    },
    processWatchdog(4),
  );

  test(
    "an upgrade pull request whose template-owned file differs from what the template renders gets a Repair to take the rendered content from the Template upgrade's apply, not a checkout of the base",
    async () => {
      const repo = repository();
      const rendered = `${read(repo, templateOwned)}\nexport const next = 1;\n`;
      upgradeCommit(repo, { [templateOwned]: rendered });
      commitIn(repo, "fix: a local tweak", {
        [templateOwned]: `${rendered}export const local = 1;\n`,
      });
      const checked = await checkTemplateOwned(repo);
      const repair = checked.stderr
        .split("\n")
        .find((line) => line.startsWith("Repair: "));
      expect([checked.exit, repair]).toEqual([
        1,
        `Repair: take the content the template renders for each file changed beside the upgrade: from the template checkout, rerun bun run upgrade apply --repository <this repository> --to ${"f".repeat(40)} and keep its copy of that file (in a conflict, take the template's side), never git checkout origin/main, which restores the copy from before the upgrade. If the edit cannot wait, ${hatchLine} to this pull request's changeset (bun run --bun changeset add). Then run bun run check:template-owned-paths again.`,
      ]);
    },
    processWatchdog(2),
  );

  test(
    "a branch that records its own hand edit in templateOwnedPaths and touches .template.json without a new templateRevision is refused as a hand edit",
    async () => {
      const repo = repository();
      const edited = `${read(repo, templateOwned)}\nexport const local = 1;\n`;
      writeFileSync(join(repo, templateOwned), edited);
      const surface = jsonAt(repo, "public-surface.json");
      surface.templateOwnedPaths = {
        ...ownedPathsOf(surface),
        [templateOwned]: blobEntry(repo, templateOwned),
      };
      commitIn(repo, "fix: record a local edit", {
        [templateOwned]: edited,
        "public-surface.json": `${JSON.stringify(surface, null, 2)}\n`,
        ".template.json": `${JSON.stringify(jsonAt(repo, ".template.json"))}\n`,
      });
      const checked = await checkTemplateOwned(repo);
      expect([checked.exit, checked.stderr.split("\n")[0]]).toEqual([
        1,
        `${templateOwned} is template-owned and this branch changes, renames or deletes it, or removes its templateOwnedPaths entry, by hand.`,
      ]);
    },
    processWatchdog(2),
  );

  test(
    "renaming a template-owned file to a repository path is refused as a deletion of the template-owned file",
    async () => {
      const repo = repository();
      git(repo, "mv", templateOwned, "src/gated-paths.ts");
      git(repo, "commit", "--quiet", "--no-verify", "-m", "refactor: move");
      const checked = await checkTemplateOwned(repo);
      expect([checked.exit, checked.stderr.split("\n")[0]]).toEqual([
        1,
        `${templateOwned} is template-owned and this branch changes, renames or deletes it, or removes its templateOwnedPaths entry, by hand.`,
      ]);
    },
    processWatchdog(2),
  );

  test(
    "a hand edit whose changeset carries a Template-owned edit line passes, and a reasonless line does not",
    async () => {
      const edit = (reason: string) => {
        const repo = repository();
        commitIn(repo, "fix: patch the gate locally", {
          [templateOwned]: `${read(repo, templateOwned)}\nexport const local = 1;\n`,
          ".changeset/local-gate.md": `---\n---\n\nTemplate-owned edit:${reason}\n`,
        });
        return repo;
      };
      const stated = await checkTemplateOwned(
        edit(" the upstream fix is template issue 999"),
      );
      const reasonless = await checkTemplateOwned(edit(""));
      expect([stated, reasonless.exit]).toEqual([{ exit: 0, stderr: "" }, 1]);
    },
    processWatchdog(4),
  );

  test(
    "a public-surface.json without templateOwnedPaths refuses with a Repair to run the Template upgrade, never passing as no template-owned files",
    async () => {
      const repo = repository();
      const surface = Object.fromEntries(
        Object.entries(jsonAt(repo, "public-surface.json")).filter(
          ([key]) => key !== "templateOwnedPaths",
        ),
      );
      commitIn(repo, "chore: an older surface", {
        "public-surface.json": `${JSON.stringify(surface, null, 2)}\n`,
        [templateOwned]: `${read(repo, templateOwned)}\nexport const local = 1;\n`,
      });
      const checked = await checkTemplateOwned(repo);
      expect(checked.exit, checked.stderr).toBe(1);
      expect(checked.stderr).toContain(
        "public-surface.json records no templateOwnedPaths",
      );
      expect(checked.stderr).toContain("Repair: run the Template upgrade");
    },
    processWatchdog(2),
  );

  test(
    "a non-string templateOwnedPaths entry refuses with its path, value type and a Repair, never dropping it as unowned",
    async () => {
      const cases: readonly (readonly [string, unknown])[] = [
        ["null", null],
        ["number", 123],
        ["boolean", true],
        ["array", []],
        ["object", {}],
      ];
      for (const [label, badValue] of cases) {
        const repo = repository();
        const surface = jsonAt(repo, "public-surface.json");
        surface.templateOwnedPaths = {
          ...ownedPathsOf(surface),
          [templateOwned]: badValue,
        };
        commitIn(repo, `chore: corrupt owned entry with ${label}`, {
          "public-surface.json": `${JSON.stringify(surface, null, 2)}\n`,
        });
        const checked = await checkTemplateOwned(repo);
        expect(checked.exit, `${label}: ${checked.stderr}`).toBe(1);
        expect(checked.stderr).toContain(
          `public-surface.json has a non-string templateOwnedPaths entry for ${templateOwned} (${label})`,
        );
        expect(checked.stderr).toContain("Repair:");
      }
    },
    processWatchdog(6),
  );

  test(
    "a non-string templateOwnedPaths entry at the merge base refuses with a Repair, never falling back to an empty base map",
    async () => {
      const repo = repository();
      const baseSurface = jsonAt(repo, "public-surface.json");
      baseSurface.templateOwnedPaths = {
        ...ownedPathsOf(baseSurface),
        [templateOwned]: null,
      };
      commitIn(repo, "chore: corrupt base surface", {
        "public-surface.json": `${JSON.stringify(baseSurface, null, 2)}\n`,
      });
      git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
      const headSurface = jsonAt(repo, "public-surface.json");
      const rest = Object.fromEntries(
        Object.entries(ownedPathsOf(headSurface)).filter(
          ([path]) => path !== templateOwned,
        ),
      );
      headSurface.templateOwnedPaths = rest;
      commitIn(repo, "fix: drop owned entry and edit file", {
        "public-surface.json": `${JSON.stringify(headSurface, null, 2)}\n`,
        [templateOwned]: `${read(repo, templateOwned)}\nexport const local = 1;\n`,
      });
      const checked = await checkTemplateOwned(repo);
      expect(checked.exit, checked.stderr).toBe(1);
      expect(checked.stderr).toContain(
        `has a non-string templateOwnedPaths entry for ${templateOwned} (null)`,
      );
      expect(checked.stderr).toContain("Repair:");
    },
    processWatchdog(3),
  );

  test(
    "in a Workspace repository a hand edit to a template-owned package file is refused, and one to the Front door package's commands passes",
    async () => {
      const owned = "packages/test-support/src/test-run.ts";
      const refused = repository("workspace");
      commitIn(refused, "fix: local test run", {
        [owned]: `${read(refused, owned)}\nexport const local = 1;\n`,
      });
      const passed = repository("workspace");
      const commands = "packages/demo/src/commands.ts";
      commitIn(passed, "feat: a command", {
        [commands]: `${read(passed, commands)}\nexport const added = 1;\n`,
      });
      const refusedChecked = await checkTemplateOwned(refused);
      expect([
        refusedChecked.exit,
        refusedChecked.stderr.split("\n")[0],
        await checkTemplateOwned(passed),
      ]).toEqual([
        1,
        `${owned} is template-owned and this branch changes, renames or deletes it, or removes its templateOwnedPaths entry, by hand.`,
        { exit: 0, stderr: "" },
      ]);
    },
    processWatchdog(4),
  );
});

test("the first Template upgrade after this change adds templateOwnedPaths to a repository's public-surface.json with no conflict, keeping its own keys", () => {
  const surface = (extra: Record<string, unknown>) =>
    `${JSON.stringify({ exports: ["src/**/*.ts"], templatePaths: ["a.ts"], ...extra }, null, 2)}\n`;
  const owned = { "scripts/a.ts": `100644 ${"a".repeat(40)}` };
  const merged = mergeTemplateUpgradeJson(
    surface({ consumedExports: ["x"] }),
    surface({}),
    surface({ templateOwnedPaths: owned }),
    "public-surface.json",
  );
  expect({
    conflicts: merged?.conflictPaths,
    merged: JSON.parse(merged?.mergedText ?? "null") as unknown,
  }).toEqual({
    conflicts: [],
    merged: {
      exports: ["src/**/*.ts"],
      templatePaths: ["a.ts"],
      consumedExports: ["x"],
      templateOwnedPaths: owned,
    },
  });
});
