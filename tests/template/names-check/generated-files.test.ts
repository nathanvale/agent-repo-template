import { expect, test } from "bun:test";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { isGeneratedPath } from "../../../scripts/generated-files.ts";
import { runCommand } from "../../support/bootstrap-cli-fixture.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { repository } from "./fixture-tree.ts";
import {
  glossary,
  givenStagedAndAgainst,
  namesCheckFixture,
  put,
} from "./names-check-fixture.ts";

const { folder, plainWordsRepository } = namesCheckFixture();

const wranglerLock = ".config/mise/locks/npm-wrangler/4.176.0/aube-lock.yaml";
const wranglerManifest = ".config/mise/locks/npm-wrangler/4.176.0/package.json";
const rootLock = ".mise/locks/pypi-ruff/0.8.0/uv.lock";
const unformatted = "lockfileVersion:   '9.0'\nimporters:   {  }\n";

test("a generated path is bun.lock, a mise lock folder or a file under one, wherever it sits", () => {
  for (const path of [
    "bun.lock",
    "packages/cli/bun.lock",
    ".config/mise/locks",
    wranglerLock,
    wranglerManifest,
    ".mise/locks",
    rootLock,
    "packages/cli/.mise/locks/npm-x/1.0.0/package.json",
    "packages/cli/.mise/locks",
    "packages/cli/.config/mise/locks",
  ])
    expect({ path, generated: isGeneratedPath(path) }).toEqual({
      path,
      generated: true,
    });
  for (const path of [
    ".config",
    ".config/mise",
    ".config/mise.toml",
    "mise.lock",
    ".config/mise/lockstep/notes.md",
    "docs/mise/locks/notes.md",
    "bun.lock.md",
  ])
    expect({ path, generated: isGeneratedPath(path) }).toEqual({
      path,
      generated: false,
    });
});

test(
  "the names check skips the words of mise lock folders, Avoid words included, in every mode, and still judges a folder that also holds another file",
  async () => {
    const root = plainWordsRepository(
      JSON.stringify({
        words: [
          { word: "apply", reason: "Fixture." },
          { word: "pattern", reason: "Fixture." },
          { word: "src", reason: "Fixture." },
        ],
      }),
    );
    put(
      root,
      "GLOSSARY.md",
      `${glossary}\n**Workspace package**:\nA package in the workspace.\n_Avoid_: package\n`,
    );
    git(root, "add", "--", "GLOSSARY.md");
    git(root, "commit", "--quiet", "-m", "package is an Avoid word");
    for (const path of [wranglerLock, wranglerManifest, rootLock])
      put(root, path, unformatted);
    git(root, "add", "--", wranglerLock, wranglerManifest, rootLock);
    const passed = { code: 0, stderr: "" };
    for (const path of [wranglerManifest, rootLock])
      expect({
        path,
        results: await givenStagedAndAgainst(root, path),
      }).toEqual({ path, results: [passed, passed, passed] });
    const sibling = ".config/mise/pattern.md";
    put(root, sibling, "Fixture.\n");
    git(root, "add", "--", sibling);
    const [, staged] = await givenStagedAndAgainst(root, sibling);
    expect({
      code: staged?.code,
      stderr: staged?.stderr,
      mise: staged?.stderr.includes('.config/mise uses "mise"'),
      locks: staged?.stderr.includes("locks"),
    }).toMatchObject({ code: 1, mise: true, locks: false });
  },
  processWatchdog(6),
);

test(
  "a committed mise lock folder lends no words to a later name, and a lock file moved out of one is judged by its new name",
  async () => {
    const root = plainWordsRepository(
      JSON.stringify({
        words: [
          { word: "apply", reason: "Fixture." },
          { word: "src", reason: "Fixture." },
        ],
      }),
    );
    const committedLock = ".mise/locks/npm-aube/1.0.0/aube-lock.yaml";
    put(root, committedLock, unformatted);
    git(root, "add", "--", committedLock);
    git(root, "commit", "--quiet", "-m", "lock folder");
    put(root, "src/aube.ts", "export {};\n");
    git(root, "add", "--", "src/aube.ts");
    const [, borrowed] = await givenStagedAndAgainst(root, "src/aube.ts");
    git(root, "rm", "--quiet", "--cached", "--", "src/aube.ts");
    git(root, "mv", committedLock, "src/aube-lock.yaml");
    const [, moved] = await givenStagedAndAgainst(root, "src/aube-lock.yaml");
    expect({
      borrowed: borrowed?.stderr.includes('"aube"'),
      moved: moved?.stderr.includes('"aube"'),
      codes: [borrowed?.code, moved?.code],
      stderr: [borrowed?.stderr, moved?.stderr],
    }).toMatchObject({ borrowed: true, moved: true, codes: [1, 1] });
  },
  processWatchdog(6),
);

test.each([
  ["the template's", "biome.json"],
  ["the generated repository's", "generated-repository/settings/biome.json"],
])(
  "%s biome.json leaves every generated folder unformatted and still formats other YAML",
  async (_whose, config) => {
    const root = folder();
    const rootYaml = ".mise/locks/npm-x/1.0.0/aube-lock.yaml";
    const files = [wranglerLock, rootYaml, "docs/control.yaml"];
    for (const path of files) put(root, path, unformatted);
    copyFileSync(join(repository, config), join(root, "biome.json"));
    const formatted = await runCommand(root, [
      join(repository, "node_modules/.bin/biome"),
      "format",
      "--vcs-enabled=false",
      ".",
    ]);
    const output = `${formatted.stdout}${formatted.stderr}`;
    expect({
      output,
      exitCode: formatted.exitCode,
      control: output.includes("docs/control.yaml"),
      generated: files.filter(
        (path) => path !== "docs/control.yaml" && output.includes(path),
      ),
    }).toMatchObject({ exitCode: 1, control: true, generated: [] });
  },
  processWatchdog(1),
);
