import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { commitIn } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  checkTemplateOwned,
  generatedRepositories,
  jsonAt,
  ownedPathsOf,
  read,
} from "../../support/template-owned-fixture.ts";

const repository = generatedRepositories();
const pointer = ".agents/skills/verify-cli/SKILL.md";
const fullSkill = "node_modules/agent-cli-kernel/skills/verify-cli/SKILL.md";
const movedCommit = "a".repeat(40);
const pinnedLine = /^Pinned commit: `[0-9a-f]{40}`$/m;
const kernelPin = /("agent-cli-kernel": "[^"\n]*#)[0-9a-f]{40}"/;
const description = "description: Prove a CLI after the Pin move.";
const rerun = "bun run check:template-owned-paths";

function pinMoved(repo: string): string {
  return read(repo, "package.json").replace(
    kernelPin,
    (_line, start: string) => `${start}${movedCommit}"`,
  );
}

function regenerated(repo: string, withDescription = false): string {
  const moved = read(repo, pointer).replace(
    pinnedLine,
    `Pinned commit: \`${movedCommit}\``,
  );
  return withDescription
    ? moved.replace(/^description: .*$/m, description)
    : moved;
}

function installFullSkill(repo: string): void {
  mkdirSync(dirname(join(repo, fullSkill)), { recursive: true });
  writeFileSync(
    join(repo, fullSkill),
    `---\nname: verify-cli\n${description}\n---\n\n# Full skill\n`,
  );
}

describe.each(["one-package", "workspace"])(
  "in a %s repository the pointer skill gate",
  (layout) => {
    test(
      "passes a Pin move that rewrites only the generated lines, and refuses a pointer that keeps the old description the installed full skill replaced",
      async () => {
        const moved = repository(layout);
        installFullSkill(moved);
        commitIn(moved, "chore(kernel): move the Pin", {
          "package.json": pinMoved(moved),
          [pointer]: regenerated(moved, true),
        });
        const stale = repository(layout);
        installFullSkill(stale);
        commitIn(stale, "chore(kernel): move the Pin", {
          "package.json": pinMoved(stale),
          [pointer]: regenerated(stale),
        });
        expect({
          moved: await checkTemplateOwned(moved),
          stale: (await checkTemplateOwned(stale)).exit,
        }).toEqual({ moved: { exit: 0, stderr: "" }, stale: 1 });
      },
      processWatchdog(4),
    );

    test(
      "refuses a hand edit to a pointer, even with the changeset escape line, naming the file and the command that regenerates it, and that command repairs it",
      async () => {
        const repo = repository(layout);
        commitIn(repo, "docs: tune the pointer", {
          [pointer]: `${read(repo, pointer)}\nA local note.\n`,
          ".changeset/tune.md":
            "---\n---\n\nTemplate-owned edit: the pointer needs a note.\n",
        });
        const refused = await checkTemplateOwned(repo);
        const written = await checkTemplateOwned(
          repo,
          "--write-pointer-skills",
        );
        commitIn(repo, "docs: regenerate the pointer", {
          [pointer]: read(repo, pointer),
        });
        expect({
          exit: refused.exit,
          first: refused.stderr.split("\n")[0],
          repair: refused.stderr.includes(
            `Repair: run ${rerun} -- --write-pointer-skills, which rewrites each file from its origin/main copy`,
          ),
          written,
          after: await checkTemplateOwned(repo),
        }).toEqual({
          exit: 1,
          first: `${pointer} is a generated pointer skill and differs from what the Pin regenerates from its origin/main copy: only its Pinned commit, name and description lines may change, and only to what the Pin gives. Never edit it by hand.`,
          repair: true,
          written: { exit: 0, stderr: "" },
          after: { exit: 0, stderr: "" },
        });
      },
      processWatchdog(4),
    );

    test(
      "refuses a hand edit to a pointer that also removes its templateOwnedPaths entry, even with the changeset escape line",
      async () => {
        const repo = repository(layout);
        const surface = jsonAt(repo, "public-surface.json");
        surface.templateOwnedPaths = Object.fromEntries(
          Object.entries(ownedPathsOf(surface)).filter(
            ([path]) => path !== pointer,
          ),
        );
        commitIn(repo, "docs: tune the pointer and drop its entry", {
          [pointer]: `${read(repo, pointer)}\nA local note.\n`,
          "public-surface.json": `${JSON.stringify(surface, null, 2)}\n`,
          ".changeset/tune.md":
            "---\n---\n\nTemplate-owned edit: the pointer needs a note.\n",
        });
        const refused = await checkTemplateOwned(repo);
        expect({
          exit: refused.exit,
          pointerRefused: refused.stderr.includes(
            `${pointer} is a generated pointer skill and differs from what the Pin regenerates`,
          ),
        }).toEqual({ exit: 1, pointerRefused: true });
      },
      processWatchdog(2),
    );
  },
);
