import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkRoutesBlock,
  generatedNamesCommand,
  languageServerPinMatches,
  namingRoutesBlock,
  templateNamesCommand,
  turborepoBlock,
  turborepoBlockName,
} from "../../../src/bootstrap/agents-routes.ts";
import { CliError } from "../../../src/shared/cli-error.ts";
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
import { ownedFolders } from "../../support/fixture-files.ts";
import { templateCopy, turbo } from "../../support/turbo-fixture.ts";

const folder = ownedFolders();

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

test("the template's AGENTS.md holds the check routes, the naming routes and Turborepo's block, each as the template variant writes it", () => {
  expect(markedBlockOf(agents, checkRoutesBlockName)).toBe(
    checkRoutesBlock("template"),
  );
  expect(markedBlockOf(agents, namingRoutesBlockName)).toBe(
    namingRoutesBlock(templateNamesCommand),
  );
  expect(markedBlockOf(agents, turborepoBlockName)).toBe(turborepoBlock());
});

test("the check routes name the rerun question and what its three exit codes mean", () => {
  const block = checkRoutesBlock();
  expect(block).toContain(
    "`bunx turbo query affected --tasks build test --exit-code`",
  );
  expect(block).toContain(
    "Exit 1 means affected tasks were found, 0 means none, and 2 means an error.",
  );
  expect(block).toContain("`bunx turbo ls --output=json`");
  expect(block).toContain("`bunx turbo run build test --affected`");
});

test("the check routes name the Fallow audit, guard, Decision section and recorded hits lines", () => {
  const block = checkRoutesBlock();
  expect(block).toContain(
    "`bunx fallow audit --format json --quiet --explain`",
  );
  expect(block).toContain("`bunx fallow guard --format json --quiet <path>`");
  expect(block).toContain(
    "`bunx fallow decision-surface --base origin/main --format json --quiet`",
  );
  expect(block).toContain('headed "Decisions in this change"');
  expect(block).toContain("`recorded-hits/`");
  expect(block).toContain("`bunx fallow baselines prune`");
});

test("the naming routes hold the three lines, with each variant's own names check", () => {
  for (const command of [templateNamesCommand, generatedNamesCommand]) {
    const lines = namingRoutesBlock(command)
      .split("\n")
      .filter((line) => line.startsWith("- "));
    expect(lines).toEqual([
      "- While designing, run `domain-modeling`: it finds the terms and records them in `GLOSSARY.md`.",
      "- To structure or audit the glossary (one preferred term per concept, synonyms on _Avoid_), run `taxonomy-design`.",
      `- Name files, folders and symbols with glossary terms; \`${command}\` enforces it.`,
    ]);
  }
});

test("the template's check routes name the Stop hook and pending, and a generated repository's do not", () => {
  const stopHook = "`bun run stop-hook`";
  const pending = "`bun run pending`";
  expect(checkRoutesBlock("template")).toContain(stopHook);
  expect(checkRoutesBlock("template")).toContain(
    "steps aside after three blocked stops in a row",
  );
  expect(checkRoutesBlock("template")).toContain(pending);
  expect(checkRoutesBlock()).not.toContain("stop-hook");
  expect(checkRoutesBlock()).not.toContain("pending");
});

test.each([
  ["the template", "package.json", templateNamesCommand, "template"],
  [
    "a generated repository",
    "generated-repository/settings/package.json",
    generatedNamesCommand,
    "generated",
  ],
] as const)(
  "%s names only commands its package.json has",
  (_home, manifest, namesCommand, variant) => {
    const scripts = scriptsOf(manifest);
    expect(routeCommandProblems(checkRoutesBlock(variant), scripts)).toEqual(
      [],
    );
    expect(
      routeCommandProblems(namingRoutesBlock(namesCommand), scripts),
    ).toEqual([]);
  },
);

test("only the template's check routes name the fresh worktree route, because a generated repository has no setup", () => {
  const route =
    "- Fresh worktree: `bun install --frozen-lockfile && bun run setup`.";
  expect(checkRoutesBlock("template")).toContain(route);
  expect(checkRoutesBlock()).not.toContain("bun run setup");
  expect(checkRoutesBlock()).not.toContain(route);
  expect(scriptsOf("package.json")).toContain("setup");
  expect(scriptsOf("generated-repository/settings/package.json")).not.toContain(
    "setup",
  );
  expect(
    routeCommandProblems(checkRoutesBlock("template"), ["check"]),
  ).toContain(
    "The block names bun run setup, and package.json has no script setup. Repair: name a script the repository has, or add the script.",
  );
});

test("both variants name the edit-time language server route and its fallback when both pin the same native compiler", () => {
  expect(languageServerPinMatches(ROOT)).toBe(true);
  for (const block of [checkRoutesBlock(), checkRoutesBlock("template")]) {
    expect(block).toContain(
      "Edit-time type errors for one file, before saving: TypeScript's language server, `tsc --lsp --stdio`, with pull diagnostics (`textDocument/diagnostic`)",
    );
    expect(block).toContain(
      "your harness's setup starts it; the template does not",
    );
    expect(block).toContain(
      "Fallback: `bun check --no-script` or `bun run check`.",
    );
  }
});

test("the generated check routes omit the language server route when the generated repository pins a different native compiler", () => {
  const root = folder("agents-routes-pins-");
  mkdirSync(join(root, "generated-repository", "settings"), {
    recursive: true,
  });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      devDependencies: { "@typescript/native": "npm:typescript@7.1.0-beta" },
    }),
  );
  writeFileSync(
    join(root, "generated-repository", "settings", "package.json"),
    JSON.stringify({
      devDependencies: { "@typescript/native": "npm:typescript@7.0.0" },
    }),
  );

  expect(languageServerPinMatches(root)).toBe(false);
  const generated = checkRoutesBlock(
    "generated",
    languageServerPinMatches(root),
  );
  expect(generated).not.toContain("tsc --lsp --stdio");
  expect(generated).not.toContain("textDocument/diagnostic");
});

test("languageServerPinMatches refuses an invalid or unreadable manifest with a manifest-specific Repair", () => {
  const root = folder("agents-routes-invalid-manifest-");
  mkdirSync(join(root, "generated-repository", "settings"), {
    recursive: true,
  });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      devDependencies: { "@typescript/native": "npm:typescript@7.1.0-beta" },
    }),
  );
  const badManifest = join(root, "generated-repository/settings/package.json");
  writeFileSync(badManifest, "{not valid json");

  let parseCaught: unknown;
  try {
    languageServerPinMatches(root);
  } catch (error) {
    parseCaught = error;
  }
  expect(parseCaught).toBeInstanceOf(CliError);
  if (parseCaught instanceof CliError) {
    expect(parseCaught.code, parseCaught.message).toBe("manifest_invalid_json");
    expect(parseCaught.message).toContain(badManifest);
    expect(parseCaught.repair).toContain(`restore ${badManifest}`);
  }

  rmSync(badManifest);
  let readCaught: unknown;
  try {
    languageServerPinMatches(root);
  } catch (error) {
    readCaught = error;
  }
  expect(readCaught).toBeInstanceOf(CliError);
  if (readCaught instanceof CliError) {
    expect(readCaught.code, readCaught.message).toBe("manifest_unreadable");
    expect(readCaught.message).toContain(badManifest);
    expect(readCaught.repair).toContain(`restore ${badManifest}`);
  }
});

test("a route naming a command the repository lacks is refused", () => {
  expect(
    routeCommandProblems(namingRoutesBlock(generatedNamesCommand), ["check"]),
  ).toEqual([
    "The block names bun run check:names, and package.json has no script check:names. Repair: name a script the repository has, or add the script.",
  ]);
  expect(
    routeCommandProblems(namingRoutesBlock(templateNamesCommand), ["check"]),
  ).toEqual([
    "The block names bun run test:area, and package.json has no script test:area. Repair: name a script the repository has, or add the script.",
  ]);
});

test("an END marker whose name differs from its BEGIN marker is refused", () => {
  const sealed = markedBlockRecord(checkRoutesBlock("template"));
  const broken = agents.replace(
    "<!-- END:agent-repo-template-check-routes -->",
    "<!-- END:agent-repo-template-check-route -->",
  );
  expect(markedBlockProblems(broken, checkRoutesBlockName, sealed)).toEqual([
    `The ${checkRoutesBlockName} block needs exactly one whole line <!-- BEGIN:${checkRoutesBlockName} --> and one whole line <!-- END:${checkRoutesBlockName} -->, and has 1 and 0. ${repair}`,
  ]);
});

test("changed owner text inside a block is refused, and text outside it passes", () => {
  const sealed = markedBlockRecord(namingRoutesBlock(templateNamesCommand));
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
    checkRoutesBlock("template").replace("Run everything", "Run all of it"),
  );
  const outside = (text: string) =>
    text.replace(markedBlockOf(text, checkRoutesBlockName), "");
  expect(outside(rewritten)).toBe(outside(agents));
  expect(rewritten).not.toBe(agents);
});

test("Turborepo, run as an agent would run it, rewrites a changed block to the committed bytes and leaves the committed block alone", () => {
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
});
