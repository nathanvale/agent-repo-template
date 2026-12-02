import { expect, test } from "bun:test";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..", "..");
const skillFolder = join(root, ".agents", "skills");
const fullSkillLine = /^Full skill: `([^`\n]+)`$/m;
const installedKernelFolder = "node_modules/agent-cli-kernel";
const installedKernel = `${installedKernelFolder}/`;
const pinnedCommitLine = /^Pinned commit: `([^`\n]*)`$/m;

type PointerSkill = {
  readonly name: string;
  readonly fullSkill: string;
  readonly pinnedCommit: string;
};

function ownValue(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  const found: unknown = Object.getOwnPropertyDescriptor(value, key)?.value;
  return found;
}

function pinnedCommit(): string {
  const manifest: unknown = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );
  const pin = ownValue(ownValue(manifest, "dependencies"), "agent-cli-kernel");
  const commit =
    typeof pin === "string" ? /#([0-9a-f]{40})$/.exec(pin)?.[1] : undefined;
  if (commit === undefined)
    throw new Error(
      `package.json pins no full kernel commit: its agent-cli-kernel dependency is ${JSON.stringify(pin)}. Repair: write the dependency as github:nathanvale/agent-cli-kernel#<full 40-character commit>.`,
    );
  return commit;
}

function pointerSkills(): PointerSkill[] {
  const names = existsSync(skillFolder) ? readdirSync(skillFolder).sort() : [];
  return names.flatMap((name) => {
    const text = readFileSync(join(skillFolder, name, "SKILL.md"), "utf8");
    const fullSkill = fullSkillLine.exec(text)?.[1];
    if (fullSkill === undefined) return [];
    return [
      {
        name,
        fullSkill,
        pinnedCommit: pinnedCommitLine.exec(text)?.[1] ?? "no Pinned commit",
      },
    ];
  });
}

test("the repository has a pointer skill", () => {
  expect(
    pointerSkills().length === 0
      ? [
          `No skill in .agents/skills names a Full skill. Repair: restore the pointer skills Bootstrap wrote, each with its Full skill and Pinned commit lines.`,
        ]
      : [],
  ).toEqual([]);
});

test("each pointer skill names the commit package.json pins", () => {
  const commit = pinnedCommit();
  expect(
    pointerSkills()
      .filter((skill) => skill.pinnedCommit !== commit)
      .map(
        ({ name, pinnedCommit }) =>
          `.agents/skills/${name}/SKILL.md names ${pinnedCommit}, and package.json pins ${commit}. Repair: write ${commit} on its Pinned commit line, then read the full skill at that commit for any change.`,
      ),
  ).toEqual([]);
});

function lockedKernel() {
  const lock = readFileSync(join(root, "bun.lock"), "utf8");
  return {
    declared:
      /"agent-cli-kernel": "[^"\n]*#([0-9a-f]{40})"/.exec(lock)?.[1] ??
      "no full kernel commit",
    resolved:
      /"agent-cli-kernel": \["agent-cli-kernel@[^"\n]*#([0-9a-f]{7,40})"/.exec(
        lock,
      )?.[1],
  };
}

function installedTag(): string | undefined {
  const tag = join(root, installedKernelFolder, ".bun-tag");
  return existsSync(tag) ? readFileSync(tag, "utf8").trim() : undefined;
}

test("bun.lock declares the commit package.json pins", () => {
  const commit = pinnedCommit();
  const { declared } = lockedKernel();
  expect(
    declared === commit
      ? []
      : [
          `bun.lock pins ${declared}, and package.json pins ${commit}. Repair: run bun install after the pin changes in package.json, commit bun.lock with it, then run bun install --frozen-lockfile.`,
        ],
  ).toEqual([]);
});

test("bun.lock resolves the kernel to the commit package.json pins", () => {
  const commit = pinnedCommit();
  const { resolved } = lockedKernel();
  expect(
    resolved !== undefined && commit.startsWith(resolved)
      ? []
      : [
          `bun.lock resolves the kernel to ${resolved ?? "no record"}, and package.json pins ${commit}. Repair: run bun update agent-cli-kernel, commit bun.lock, then run bun install --frozen-lockfile.`,
        ],
  ).toEqual([]);
});

test("the installed kernel is the commit package.json pins", () => {
  const commit = pinnedCommit();
  const installed = installedTag();
  const installedCommit = /([0-9a-f]{7,40})$/.exec(installed ?? "")?.[1];
  expect(
    installedCommit !== undefined && commit.startsWith(installedCommit)
      ? []
      : [
          `the installed kernel is ${installed ?? "not there"}, and package.json pins ${commit}. Repair: run bun install --frozen-lockfile.`,
        ],
  ).toEqual([]);
});

test("each pointer skill names a full skill inside the installed kernel", () => {
  expect(
    pointerSkills()
      .filter(
        ({ fullSkill }) =>
          !fullSkill.startsWith(installedKernel) ||
          fullSkill.split("/").includes(".."),
      )
      .map(
        ({ name, fullSkill }) =>
          `.agents/skills/${name}/SKILL.md names ${fullSkill}, which is not inside the installed kernel, ${installedKernel}. Repair: write the path of the skill the installed kernel ships, as ${installedKernel}skills/<name>/SKILL.md, on its Full skill line.`,
      ),
  ).toEqual([]);
});

test("the installed kernel holds the full skill each pointer skill names", () => {
  const commit = pinnedCommit();
  expect(
    pointerSkills()
      .filter(
        ({ fullSkill }) =>
          !existsSync(join(root, fullSkill)) ||
          !lstatSync(join(root, fullSkill)).isFile(),
      )
      .map(
        ({ name, fullSkill }) =>
          `.agents/skills/${name}/SKILL.md names ${fullSkill}, which the installed kernel at ${commit} does not hold. Repair: run bun install --frozen-lockfile; if it is still missing, find where the kernel at ${commit} keeps the skill and write that path on its Full skill line.`,
      ),
  ).toEqual([]);
});

test("AGENTS.md sends agents to each pointer skill and names the verifier's ready and sweep commands", () => {
  const agents = readFileSync(join(root, "AGENTS.md"), "utf8");
  const verifier =
    "bun node_modules/agent-cli-kernel/skills/verify-cli/verify.ts";
  const wanted = [
    "## Kernel skills",
    "(.agents/skills/agent-cli-kernel/SKILL.md)",
    "(.agents/skills/verify-cli/SKILL.md)",
    `${verifier} ready src/cli.ts`,
    `${verifier} sweep src/cli.ts`,
  ];
  expect(
    wanted
      .filter((line) => !agents.includes(line))
      .map(
        (line) =>
          `AGENTS.md does not hold ${line}. Repair: restore the Kernel skills section from the pointer skills' commands.`,
      ),
  ).toEqual([]);
});
