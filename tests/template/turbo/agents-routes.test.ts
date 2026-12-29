import { expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkRoutesBlock,
  namingRoutesBlock,
  turborepoBlock,
} from "../../../src/bootstrap/agents-routes.ts";
import {
  checkRoutesBlockName,
  namingRoutesBlockName,
  routeCommandProblems,
} from "../../../scripts/check-standards-block.ts";
import {
  markedBlockOf,
  markedBlockProblems,
  markedBlockRecord,
  replaceMarkedBlock,
} from "../../../scripts/marked-block.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { templateCopy, turbo } from "../../support/turbo-fixture.ts";

const turborepoBlockName = "turborepo-agent-rules";

const agents = readFileSync(join(ROOT, "AGENTS.md"), "utf8");
const repair = "Repair: restore the block; put repository rules outside it.";

function scriptsOf(file: string): string[] {
  const parsed: unknown = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
  const scripts: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "scripts")
      : undefined;
  return typeof scripts === "object" && scripts !== null
    ? Object.keys(scripts)
    : [];
}

test("the template's AGENTS.md holds the check routes, the naming routes and Turborepo's block, each as the code writes it", () => {
  expect(markedBlockOf(agents, checkRoutesBlockName)).toBe(checkRoutesBlock());
  expect(markedBlockOf(agents, namingRoutesBlockName)).toBe(
    namingRoutesBlock(),
  );
  expect(markedBlockOf(agents, turborepoBlockName)).toBe(turborepoBlock());
});

test("the check routes name the Fallow guard and Decision section lines", () => {
  const block = checkRoutesBlock();
  expect(block).toContain("`bunx fallow guard --format json --quiet <path>`");
  expect(block).toContain(
    "`bunx fallow decision-surface --base origin/main --format json --quiet`",
  );
  expect(block).toContain('headed "Decisions in this change"');
});

test("the naming routes hold the two skill lines and leave the names check to its gates", () => {
  const lines = namingRoutesBlock()
    .split("\n")
    .filter((line) => line.startsWith("- "));
  expect(lines).toEqual([
    "- While designing, run `domain-modeling`: it finds the terms and records them in `GLOSSARY.md`.",
    "- To structure or audit the glossary (one preferred term per concept, synonyms on _Avoid_), run `taxonomy-design`.",
  ]);
});

const scriptRoute = /^bun run (?:--silent )?([\w:-]+)$/;

test.each([
  ["template", "package.json"],
  ["generated", "generated-repository/settings/package.json"],
] as const)(
  "every %s route line names a command an agent cannot find in package.json scripts",
  (_variant, manifest) => {
    const scripts = scriptsOf(manifest);
    const onlyScripts = [checkRoutesBlock(), namingRoutesBlock()]
      .flatMap((block) => block.split("\n"))
      .filter((line) => line.startsWith("- "))
      .filter((line) =>
        [...line.matchAll(/`([^`]+)`/g)].every(([, code = ""]) =>
          scripts.includes(scriptRoute.exec(code)?.[1] ?? ""),
        ),
      );
    expect(onlyScripts).toEqual([]);
  },
);

test("the check routes do not name the Stop hook, pending or the quick loop, because each is a package.json script", () => {
  for (const script of ["stop-hook", "pending", "test:quick"])
    expect(checkRoutesBlock()).not.toContain(`bun run ${script}`);
});

test.each([
  ["the template", "package.json", "template"],
  [
    "a generated repository",
    "generated-repository/settings/package.json",
    "generated",
  ],
] as const)(
  "%s names only commands its package.json has",
  (_home, manifest) => {
    const scripts = scriptsOf(manifest);
    expect(routeCommandProblems(checkRoutesBlock(), scripts)).toEqual([]);
    expect(routeCommandProblems(namingRoutesBlock(), scripts)).toEqual([]);
  },
);

test("a route naming a command the repository lacks is refused, also after && in a chained command", () => {
  expect(
    routeCommandProblems(
      `${checkRoutesBlock()}\n- Fresh worktree: \`bun install --frozen-lockfile && bun run setup --no-tasks\`.`,
      [],
    ),
  ).toEqual([
    "The block names bun run setup, and package.json has no script setup. Repair: name a script the repository has, or add the script.",
  ]);
});

test("an END marker whose name differs from its BEGIN marker is refused", () => {
  const sealed = markedBlockRecord(checkRoutesBlock());
  const broken = agents.replace(
    "<!-- END:agent-repo-template-check-routes -->",
    "<!-- END:agent-repo-template-check-route -->",
  );
  expect(markedBlockProblems(broken, checkRoutesBlockName, sealed)).toEqual([
    `The ${checkRoutesBlockName} block needs exactly one whole line <!-- BEGIN:${checkRoutesBlockName} --> and one whole line <!-- END:${checkRoutesBlockName} -->, and has 1 and 0. ${repair}`,
  ]);
});

test("changed owner text inside a block is refused, and text outside it passes", () => {
  const sealed = markedBlockRecord(namingRoutesBlock());
  expect(
    markedBlockProblems(
      agents.replace("run `taxonomy-design`", "run `glossary-design`"),
      namingRoutesBlockName,
      sealed,
    ),
  ).toEqual([
    `The ${namingRoutesBlockName} block differs from the block recorded for it. ${repair}`,
  ]);
  expect(
    markedBlockProblems(
      `${agents}\nThis repository's own text.\n`,
      namingRoutesBlockName,
      sealed,
    ),
  ).toEqual([]);
});

test("a block rewrite leaves the text outside the block as it was", () => {
  const rewritten = replaceMarkedBlock(
    agents,
    checkRoutesBlockName,
    checkRoutesBlock().replace("Apply safe lint fixes", "Apply lint fixes"),
  );
  const outside = (text: string) =>
    text.replace(markedBlockOf(text, checkRoutesBlockName), "");
  expect(outside(rewritten)).toBe(outside(agents));
  expect(rewritten).not.toBe(agents);
});

test(
  "Turborepo, run as an agent would run it, rewrites a changed block to the committed bytes and leaves the committed block alone",
  () => {
    const copy = templateCopy("agents-block-");
    try {
      const file = join(copy.root, "AGENTS.md");
      turbo(copy.root, ["ls"], { CLAUDECODE: "1" });
      expect(readFileSync(file, "utf8")).toBe(agents);
      writeFileSync(
        file,
        agents.replace(
          markedBlockOf(agents, turborepoBlockName),
          `<!-- BEGIN:${turborepoBlockName} -->\nchanged\n<!-- END:${turborepoBlockName} -->`,
        ),
      );
      turbo(copy.root, ["ls"], { CLAUDECODE: "1" });
      expect(readFileSync(file, "utf8")).toBe(agents);
    } finally {
      rmSync(copy.folder, { recursive: true, force: true });
    }
  },
  processWatchdog(2),
);
