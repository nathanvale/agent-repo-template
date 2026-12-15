import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

function dropBlobAtBase(repo: string, path: string): string {
  const mergeBase = git(repo, "rev-parse", "origin/main");
  const blob = git(repo, "rev-parse", `${mergeBase}:${path}`);
  rmSync(
    join(
      repo,
      git(
        repo,
        "rev-parse",
        "--git-path",
        `objects/${blob.slice(0, 2)}/${blob.slice(2)}`,
      ),
    ),
  );
  return mergeBase;
}

function recordHandEdit(repo: string): void {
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
  });
}

function dropOwnedEntry(repo: string): void {
  const surface = jsonAt(repo, "public-surface.json");
  surface.templateOwnedPaths = Object.fromEntries(
    Object.entries(ownedPathsOf(surface)).filter(
      ([path]) => path !== templateOwned,
    ),
  );
  commitIn(repo, "fix: drop an owned entry and edit its file", {
    "public-surface.json": `${JSON.stringify(surface, null, 2)}\n`,
    [templateOwned]: `${read(repo, templateOwned)}\nexport const local = 1;\n`,
  });
}

test.each([
  {
    unread: ".template.json",
    branch: "records its own hand edit in templateOwnedPaths",
    edit: recordHandEdit,
  },
  {
    unread: "public-surface.json",
    branch: "drops the edited file from templateOwnedPaths",
    edit: dropOwnedEntry,
  },
])(
  "a failed git read of $unread at the merge base refuses with the git cause and a Repair when the branch $branch, never reading the failure as a missing file",
  async ({ unread, edit }) => {
    const repo = repository();
    edit(repo);
    const mergeBase = dropBlobAtBase(repo, unread);
    const checked = await checkTemplateOwned(repo);
    expect({
      exit: checked.exit,
      cause: checked.stderr.includes(`git show ${mergeBase}:${unread} exited`),
      repair: checked.stderr.includes(
        "Repair: fetch origin/main with full history, then run bun run check:template-owned-paths again.",
      ),
    }).toEqual({ exit: 1, cause: true, repair: true });
  },
  processWatchdog(2),
);
