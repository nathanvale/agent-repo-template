import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { decodeUtf8Strict } from "../shared/cli-error.ts";
import type { Layout } from "../shared/layout.ts";
import { SKILL_FOLDER } from "../shared/recipe.ts";
import { lstatIfPresent } from "./destination.ts";

const COMMENT_GUIDANCE = `## Comments

Lint refuses a comment in code, so say it in a name, a type or a test title.
A comment that opens with \`Platform:\` or \`Interface:\` makes a claim that a reviewer checks. It is not a way to keep a comment.

The lint rule files in config/ are the template's. Change a lint rule in the template, not here.
`;

const FIRST_COMMIT_GUIDANCE = `## First commit

Bootstrap writes files only. Make the first commit from this folder in this order, so the install turns on the commit hook before the commit:

\`\`\`sh
git init -b main
bun install --frozen-lockfile
git ls-files --others --exclude-standard -z | xargs -0 git add --
git commit -m "chore: generate the repository from the template"
\`\`\`

The staging line names every path Bootstrap wrote, \`bun.lock\` and the \`.claude/skills/\` links included. Commit the links: Claude Code finds the skills through them.
`;

const TEMPLATE_UPGRADE_GUIDANCE = `## Template upgrades

\`.template.json\` is this repository's stamp: the template commit it was made from (\`templateRevision\`) and the records of the template's Marked blocks. A Template upgrade reads it from the committed HEAD and rewrites it, so never edit it by hand.

Take a Template upgrade from a checkout of the template (nathanvale/agent-repo-template), not from here, with PATH set to this repository's folder. Preview first, then apply onto a branch:

\`\`\`sh
bun run upgrade plan --repository PATH
bun run upgrade apply --repository PATH
\`\`\`

The template's \`docs/template-upgrade.md\` is the guide. A Template upgrade does not move the kernel Pin; \`bun run pin:move <kernel commit> --repository PATH\`, also from the template checkout, does.
`;

function unquoteYamlValue(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function skillPurpose(text: string, name: string): string {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  const raw =
    frontmatter === undefined
      ? undefined
      : /^description:\s*(.+)$/m.exec(frontmatter)?.[1];
  const description = raw === undefined ? "" : unquoteYamlValue(raw);
  if (description === "") return name;
  const period = description.indexOf(". ");
  const sentence = period >= 0 ? description.slice(0, period) : description;
  const cleaned = sentence.replace(/\.$/, "").trim();
  return cleaned === "" ? name : cleaned;
}

async function skillGuidance(staging: string): Promise<string> {
  const skills = join(staging, SKILL_FOLDER);
  if ((await lstatIfPresent(skills)) === undefined) return "";
  const names = (await readdir(skills, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  if (names.length === 0) return "";
  const lines: string[] = [];
  for (const name of names) {
    const skillPath = `${SKILL_FOLDER}/${name}/SKILL.md`;
    const bytes = await readFile(join(skills, name, "SKILL.md"));
    const text = decodeUtf8Strict(bytes, skillPath);
    const purpose = skillPurpose(text, name);
    lines.push(`- ${purpose}: read \`${skillPath}\`.`);
  }
  return `The kernel's skills are installed under \`${SKILL_FOLDER}/\` (and linked under \`.claude/skills/\`). Read the matching skill before working:\n\n${lines.join("\n")}\n\n`;
}

function frontDoorPrefix(layout: Layout): string {
  return layout.kind === "workspace" ? `${layout.frontDoorPackage}/` : "";
}

function workspaceGuidance(layout: Layout): string {
  const layoutRule =
    layout.kind === "workspace"
      ? "Single-package repositories keep source under src/ only; this Workspace repository keeps deliverables under packages/. The kernel stays in the root package.json dependencies, pinned once in the root catalog, as repository tooling: the root node_modules is where the Pointer skills read it. Moving the kernel misses every JavaScript and root task's cache by design, so never move it into a package.\n"
      : "Single-package repositories keep source under src/ only; use a Workspace repository under packages/ when a repository ships multiple deliverables.\n";
  return layoutRule;
}

export async function agentsFileParts(
  staging: string,
  layout: Layout,
): Promise<{
  readonly skills: string;
  readonly frontDoor: string;
  readonly workspace: string;
  readonly comments: string;
  readonly firstCommit: string;
  readonly templateUpgrade: string;
}> {
  return {
    skills: await skillGuidance(staging),
    frontDoor: frontDoorPrefix(layout),
    workspace: workspaceGuidance(layout),
    comments: COMMENT_GUIDANCE,
    firstCommit: FIRST_COMMIT_GUIDANCE,
    templateUpgrade: TEMPLATE_UPGRADE_GUIDANCE,
  };
}
