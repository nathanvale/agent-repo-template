import { expect, test } from "bun:test";
import {
  generatedGateRepository,
  runGeneratedGate,
} from "../../support/changesets-gate-fixture.ts";
import { commitIn } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { testFolder } from "../../support/test-folder.ts";

function repositoryWith(changesets: unknown): string {
  const repo = testFolder("check-gated-repository-");
  generatedGateRepository(repo, {
    "package.json": JSON.stringify({
      name: "demo-app",
      version: "0.0.0",
      ...(changesets === undefined ? {} : { changesets }),
    }),
    "README.md": "# Demo\n",
    "skills/demo/SKILL.md": "# Demo skill\n",
    "recorded-surface.json": "{}\n",
  });
  return repo;
}

const listed = { gatedPaths: ["recorded-surface.json", "skills/**"] };
const refusal = (count: number, first: string) =>
  `This branch changes ${count} gated path(s) (first: ${JSON.stringify(first)}) and adds no changeset. Repair: run bun run --bun changeset add and choose patch, minor or major for each package the change reaches, then git add .changeset and run bun run check:changesets again.\n`;

test(
  "RG.a a path package.json changesets.gatedPaths lists, changed with no changeset, is refused with its Repair",
  async () => {
    const skill = repositoryWith(listed);
    commitIn(skill, "edit a skill", { "skills/demo/SKILL.md": "# Changed\n" });
    const surface = repositoryWith(listed);
    commitIn(surface, "edit the surface", { "recorded-surface.json": "[]\n" });
    const runs = [
      await runGeneratedGate(skill),
      await runGeneratedGate(surface),
    ];
    expect(runs.map(({ exit, stderr }) => ({ exit, stderr }))).toEqual([
      { exit: 1, stderr: refusal(1, "skills/demo/SKILL.md") },
      { exit: 1, stderr: refusal(1, "recorded-surface.json") },
    ]);
  },
  processWatchdog(2),
);

test(
  "RG.b a listed path changed with an empty changeset is refused, and with one that names a version level passes",
  async () => {
    const repo = repositoryWith(listed);
    commitIn(repo, "edit a skill with an empty changeset", {
      "skills/demo/SKILL.md": "# Changed\n",
      ".changeset/skill.md": "---\n---\n\n",
    });
    const empty = await runGeneratedGate(repo);
    commitIn(repo, "name the version level", {
      ".changeset/skill.md":
        '---\n"demo-app": patch\n---\n\nChanged the skill.\n',
    });
    const versioned = await runGeneratedGate(repo);
    expect(
      [empty, versioned].map(({ exit, stderr }) => ({ exit, stderr })),
    ).toEqual([
      {
        exit: 1,
        stderr:
          'This branch changes 1 gated path(s) (first: "skills/demo/SKILL.md") and every changeset it adds is empty (.changeset/skill.md), so none names a package and its version level. Repair: write the package and its version level in the front matter of .changeset/skill.md, as "<package name>": patch, or run bun run --bun changeset add and git add .changeset; then run bun run check:changesets again.\n',
      },
      { exit: 0, stderr: "" },
    ]);
  },
  processWatchdog(2),
);

test(
  "RG.c with no changesets.gatedPaths, or an empty list, a path outside the template's gated paths still passes with no changeset",
  async () => {
    const unset = repositoryWith(undefined);
    commitIn(unset, "edit a skill", { "skills/demo/SKILL.md": "# Changed\n" });
    const empty = repositoryWith({ gatedPaths: [] });
    commitIn(empty, "edit a skill", { "skills/demo/SKILL.md": "# Changed\n" });
    const runs = [await runGeneratedGate(unset), await runGeneratedGate(empty)];
    expect(runs.map(({ exit, stderr }) => ({ exit, stderr }))).toEqual([
      { exit: 0, stderr: "" },
      { exit: 0, stderr: "" },
    ]);
  },
  processWatchdog(2),
);

test(
  "RG.d a changesets.gatedPaths that is not a list of path patterns is refused with its Repair",
  async () => {
    const runs = [];
    for (const changesets of [
      { gatedPaths: "skills/**" },
      { gatedPaths: ["skills/**", ""] },
      { gatedPaths: [1] },
      "skills/**",
    ]) {
      const repo = repositoryWith(changesets);
      commitIn(repo, "edit the readme", { "README.md": "# Changed\n" });
      const { exit, stderr } = await runGeneratedGate(repo);
      runs.push({ exit, stderr });
    }
    const why = (shown: string) => ({
      exit: 1,
      stderr: `package.json changesets is ${shown}, which gives no gatedPaths list of path patterns, so the changeset check cannot tell which of this repository's own paths need a changeset. Repair: write "changesets": { "gatedPaths": ["skills/**"] } with one non-empty glob pattern per path, or remove it, then run bun run check:changesets again.\n`,
    });
    expect(runs).toEqual([
      why('{"gatedPaths":"skills/**"}'),
      why('{"gatedPaths":["skills/**",""]}'),
      why('{"gatedPaths":[1]}'),
      why('"skills/**"'),
    ]);
  },
  processWatchdog(4),
);

test(
  "RG.e a list the merge base holds still gates the branch that removes it",
  async () => {
    const repo = repositoryWith(listed);
    commitIn(repo, "drop the list and edit a skill", {
      "package.json": JSON.stringify({ name: "demo-app", version: "0.0.0" }),
      "skills/demo/SKILL.md": "# Changed\n",
    });
    const { exit, stderr } = await runGeneratedGate(repo);
    expect({ exit, stderr }).toEqual({
      exit: 1,
      stderr: refusal(2, "package.json"),
    });
  },
  processWatchdog(1),
);

test(
  "RG.f a malformed list on the merge base does not refuse the branch that repairs it",
  async () => {
    const repo = repositoryWith({ gatedPaths: "skills/**" });
    commitIn(repo, "repair the list", {
      "package.json": JSON.stringify({
        name: "demo-app",
        version: "0.0.0",
        changesets: listed,
      }),
      ".changeset/repair.md": "---\n---\n\n",
    });
    const { exit, stderr } = await runGeneratedGate(repo);
    expect({ exit, stderr }).toEqual({ exit: 0, stderr: "" });
  },
  processWatchdog(1),
);
