import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, statSync, writeFileSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import {
  CHANGESET_FOLDER,
  copiesOf,
  GITHUB_FOLDER,
  HOSTED_CHECK_FOLDER,
  KERNEL_LOCKFILE,
  KERNEL_RECIPE,
  LINT_RULE_FILES,
  PIN_SETTINGS,
  type Recipe,
} from "../../../src/recipe.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { siblingKernel } from "../../support/kernel-sibling.ts";
import { EXPECTED_RULE_FILES } from "../../support/lint-rule-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import {
  bootstrapRow,
  kernelRowFixture,
} from "../../support/recipe-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const ROOT = resolve(import.meta.dir, "../../..");
const bootstrapBound = 20_000;
const bootstrapTestTimeout = 30_000;
const PULL_REQUEST_TEMPLATE_PATH = ".github/pull_request_template.md";
const ISSUE_TEMPLATE_PATH = ".github/ISSUE_TEMPLATE/issue.md";
const COPILOT_INSTRUCTIONS_PATH = ".github/copilot-instructions.md";
const SOURCE_INSTRUCTIONS_PATH = ".github/instructions/src.instructions.md";
const COPILOT_SETUP_PATH = ".github/workflows/copilot-setup-steps.yml";
const GENERATED_PULL_REQUEST_TEMPLATE_PATH =
  "generated-repository/github-templates/pull_request_template.md";
const GENERATED_ISSUE_TEMPLATE_PATH =
  "generated-repository/github-templates/ISSUE_TEMPLATE/issue.md";
const GENERATED_COPILOT_INSTRUCTIONS_PATH =
  "generated-repository/github-templates/copilot-instructions.md";
const GENERATED_SOURCE_INSTRUCTIONS_PATH =
  "generated-repository/github-templates/instructions/src.instructions.md";
const GENERATED_COPILOT_SETUP_PATH =
  "generated-repository/copilot-setup/copilot-setup-steps.yml";
const EXPECTED_PULL_REQUEST_TEMPLATE = [
  "Closes #<ticket number>",
  "",
  "## Acceptance criteria",
  "",
  "> <quote the ticket's acceptance criteria>",
  "",
  "## Summary",
  "",
  "<diagram, diff-sketch, or tree>",
  "",
  "## Evidence",
  "",
  "- **Before:** <screenshot/output/failing test run>",
  "  **After:** <screenshot/output/passing test run>",
  "",
  "## Decisions in this change",
  "",
  "<the Decision section: each question from `bunx fallow decision-surface --base origin/main --format json --quiet`, with the answer>",
  "",
  "## Merge Danger",
  "",
  "**Door:** <one-way or two-way>",
  "",
  "<optional: description>",
  "",
  "**Blast Radius:** <one-word description>",
  "",
  "<optional: potential ramifications of merge>",
  "",
].join("\n");
const bootstrapFixture = kernelRowFixture();

async function filesUnder(root: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(join(root, prefix), {
    withFileTypes: true,
  })) {
    const path = join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...(await filesUnder(root, path)));
    else files.push(path);
  }
  return files;
}

async function copiedPairs(
  recipe: Recipe,
): Promise<{ from: string; to: string }[]> {
  const pairs: { from: string; to: string }[] = [];
  for (const copy of copiesOf(recipe)) {
    const source = join(ROOT, copy.from);
    for (const entry of await readdir(source, { withFileTypes: true })) {
      if (copy.only !== undefined && !copy.only.includes(entry.name)) continue;
      const paths = entry.isDirectory()
        ? await filesUnder(source, entry.name)
        : [entry.name];
      pairs.push(
        ...paths.map((path) => ({
          from: join(source, path),
          to: join(copy.into, path),
        })),
      );
    }
  }
  return pairs;
}

async function copiedFiles(recipe: Recipe): Promise<string[]> {
  return (await copiedPairs(recipe)).map(({ to }) => to);
}

function isUtf8Text(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function duplicates(values: string[]): string[] {
  return values.filter((value, index) => values.indexOf(value) !== index);
}

describe("the recipe", () => {
  test("its source folders exist and copy disjoint files", async () => {
    for (const copy of copiesOf(KERNEL_RECIPE)) {
      const source = join(ROOT, copy.from);
      expect({ source, folder: statSync(source).isDirectory() }).toEqual({
        source,
        folder: true,
      });
    }
    expect(duplicates(await copiedFiles(KERNEL_RECIPE))).toEqual([]);
  });

  test("every file it copies is UTF-8 text, because token substitution rewrites each copied file as text", async () => {
    const notText: string[] = [];
    for (const { from } of await copiedPairs(KERNEL_RECIPE))
      if (!isUtf8Text(await readFile(from))) notText.push(relative(ROOT, from));
    expect(notText).toEqual([]);
  });

  test("its Pin copies the settings whose package.json names the kernel by the token Bootstrap fills with the template's Pin", async () => {
    const { dependencies } = JSON.parse(
      await readFile(join(ROOT, PIN_SETTINGS.from, "package.json"), "utf8"),
    ) as { dependencies: Record<string, string> };
    expect({ pin: KERNEL_RECIPE.pin, dependencies }).toEqual({
      pin: PIN_SETTINGS,
      dependencies: { "agent-cli-kernel": "__KERNEL_PIN__" },
    });
  });

  test("its check command is the generated repository's bun run check", () => {
    expect(KERNEL_RECIPE.checkCommand).toBe("bun run check");
  });

  test("it copies every lint rule file into config", async () => {
    const ruleFiles = [...EXPECTED_RULE_FILES];
    expect(LINT_RULE_FILES.map((file) => `config/${file}`)).toEqual(ruleFiles);
    expect(
      (await copiedFiles(KERNEL_RECIPE))
        .filter((file) => file.startsWith("config/"))
        .toSorted(),
    ).toEqual(ruleFiles);
  });

  test("it copies the Hosted check and Copilot setup workflows into .github/workflows", async () => {
    expect(
      (await copiedFiles(KERNEL_RECIPE))
        .filter((file) => file.startsWith(`${HOSTED_CHECK_FOLDER}/`))
        .toSorted(),
    ).toEqual([
      `${HOSTED_CHECK_FOLDER}/ci.yml`,
      `${HOSTED_CHECK_FOLDER}/copilot-setup-steps.yml`,
      `${HOSTED_CHECK_FOLDER}/mutation.yml`,
    ]);
  });

  test("it copies the pull request template, issue template and Copilot instructions into .github", async () => {
    const githubTemplates = (await copiedFiles(KERNEL_RECIPE))
      .filter(
        (file) =>
          file.startsWith(`${GITHUB_FOLDER}/`) &&
          !file.startsWith(`${HOSTED_CHECK_FOLDER}/`),
      )
      .toSorted();
    expect(githubTemplates).toEqual([
      ISSUE_TEMPLATE_PATH,
      COPILOT_INSTRUCTIONS_PATH,
      SOURCE_INSTRUCTIONS_PATH,
      PULL_REQUEST_TEMPLATE_PATH,
    ]);
  });

  test("the starter kit pull request template and issue template match the generated source and pr skill block", async () => {
    const starterPullRequest = await readFile(
      join(ROOT, PULL_REQUEST_TEMPLATE_PATH),
      "utf8",
    );
    const generatedPullRequest = await readFile(
      join(ROOT, GENERATED_PULL_REQUEST_TEMPLATE_PATH),
      "utf8",
    );
    expect(starterPullRequest).toBe(EXPECTED_PULL_REQUEST_TEMPLATE);
    expect(generatedPullRequest).toBe(EXPECTED_PULL_REQUEST_TEMPLATE);

    const starterIssue = await readFile(
      join(ROOT, ISSUE_TEMPLATE_PATH),
      "utf8",
    );
    const generatedIssue = await readFile(
      join(ROOT, GENERATED_ISSUE_TEMPLATE_PATH),
      "utf8",
    );
    expect(starterIssue).toBe(generatedIssue);
    expect(starterIssue).toMatch(/^---\nname: .+\nabout: .+\n---\n/);
    expect(starterIssue).toContain("## What and why\n");
    expect(starterIssue).toContain("## What done looks like\n");
    expect(starterIssue).toContain("## Not in scope\n");
    expect(starterIssue).toContain("+++ Agent notes\n");
    expect(starterIssue).toMatch(/\n\+\+\+\n$/);
  });

  test("Bootstrap writes the pull request template byte-identical to the pr skill block plus the Closes line and the issue template", async () => {
    const { destination, request } = bootstrapFixture();
    await bootstrapRow(request);
    const pullRequestTemplate = await readFile(
      join(destination, PULL_REQUEST_TEMPLATE_PATH),
      "utf8",
    );
    const issueTemplate = await readFile(
      join(destination, ISSUE_TEMPLATE_PATH),
      "utf8",
    );
    const generatedIssue = await readFile(
      join(ROOT, GENERATED_ISSUE_TEMPLATE_PATH),
      "utf8",
    );
    expect(pullRequestTemplate).toBe(EXPECTED_PULL_REQUEST_TEMPLATE);
    expect(issueTemplate).toBe(generatedIssue);
    expect(
      await readFile(join(destination, COPILOT_INSTRUCTIONS_PATH), "utf8"),
    ).toBe(
      await readFile(join(ROOT, GENERATED_COPILOT_INSTRUCTIONS_PATH), "utf8"),
    );
    expect(
      await readFile(join(destination, SOURCE_INSTRUCTIONS_PATH), "utf8"),
    ).toBe(
      await readFile(join(ROOT, GENERATED_SOURCE_INSTRUCTIONS_PATH), "utf8"),
    );
    expect(await readFile(join(destination, COPILOT_SETUP_PATH), "utf8")).toBe(
      await readFile(join(ROOT, GENERATED_COPILOT_SETUP_PATH), "utf8"),
    );
  });

  test("Copilot setup workflow defines copilot-setup-steps with kernel sibling in the template only", async () => {
    const templateSetup = await readFile(
      join(ROOT, COPILOT_SETUP_PATH),
      "utf8",
    );
    const generatedSetup = await readFile(
      join(ROOT, GENERATED_COPILOT_SETUP_PATH),
      "utf8",
    );
    const templateDoc = Bun.YAML.parse(templateSetup) as {
      jobs?: {
        "copilot-setup-steps"?: {
          steps?: {
            uses?: string;
            run?: string;
            with?: Record<string, unknown>;
          }[];
        };
      };
    };
    const generatedDoc = Bun.YAML.parse(generatedSetup) as {
      jobs?: {
        "copilot-setup-steps"?: {
          steps?: {
            uses?: string;
            run?: string;
            with?: Record<string, unknown>;
          }[];
        };
      };
    };
    const templateSteps =
      templateDoc.jobs?.["copilot-setup-steps"]?.steps ?? [];
    const generatedSteps =
      generatedDoc.jobs?.["copilot-setup-steps"]?.steps ?? [];
    expect(templateSteps).toEqual([
      { uses: "actions/checkout@v4" },
      { uses: "oven-sh/setup-bun@v2", with: { "bun-version": "1.4.4" } },
      { run: "bun install --frozen-lockfile" },
      { uses: "./.github/actions/kernel-sibling" },
    ]);
    expect(generatedSteps).toEqual([
      { uses: "actions/checkout@v4" },
      { uses: "oven-sh/setup-bun@v2", with: { "bun-version": "1.4.4" } },
      { run: "bun install --frozen-lockfile" },
    ]);
    expect(generatedSetup).not.toContain("kernel-sibling");
  });

  test("Copilot source instructions target src and scripts and exclude cloud-agent", async () => {
    const starterSource = await readFile(
      join(ROOT, SOURCE_INSTRUCTIONS_PATH),
      "utf8",
    );
    const generatedSource = await readFile(
      join(ROOT, GENERATED_SOURCE_INSTRUCTIONS_PATH),
      "utf8",
    );
    expect(starterSource).toBe(generatedSource);
    expect(starterSource).toMatch(
      /^---\napplyTo: "src\/\*\*\/\*\.ts,scripts\/\*\*\/\*\.ts"\nexcludeAgent: "cloud-agent"\n---\n/,
    );
  });

  test("it copies the Changesets config and README into .changeset and the gated-paths script into scripts", async () => {
    const files = await copiedFiles(KERNEL_RECIPE);
    expect(
      files
        .filter((file) => file.startsWith(`${CHANGESET_FOLDER}/`))
        .toSorted(),
    ).toEqual([
      `${CHANGESET_FOLDER}/README.md`,
      `${CHANGESET_FOLDER}/config.json`,
    ]);
    expect(
      files.filter((file) => file.startsWith("scripts/")).toSorted(),
    ).toEqual(
      [
        "scripts/build-bundles.ts",
        "scripts/check-gated-paths.ts",
        "scripts/check-recorded-health-sizes.ts",
        "scripts/fallow-health-at-base-settings.ts",
        "scripts/test-run.ts",
        "scripts/check-names.ts",
        "scripts/check-file-size.ts",
        "scripts/check-fallow-gate.ts",
        "scripts/check-standards-block.ts",
        "scripts/marked-block.ts",
        "scripts/glossary.ts",
        "scripts/glossary-map.ts",
        "scripts/repository-glossary.ts",
        "scripts/glossary-additions.ts",
        "scripts/glossary-ownership.ts",
        "scripts/name-words.ts",
        "scripts/name-moves.ts",
        "scripts/plain-words.ts",
        "scripts/public-surface.ts",
        "scripts/public-declarations.ts",
        "scripts/surface-match.ts",
        "scripts/staged-texts.ts",
        "scripts/repository.ts",
        "scripts/repo-settings.ts",
        "scripts/repository-settings/github-fixture-seam.ts",
        "scripts/repository-settings/github-seam.ts",
        "scripts/repository-settings/ruleset-read.ts",
        "scripts/repository-settings/ruleset-record.ts",
        "scripts/repository-settings/settings-apply.ts",
        "scripts/repository-settings/settings-definition.ts",
        "scripts/repository-settings/settings-drift.ts",
        "scripts/repository-settings/settings-read.ts",
        "scripts/repository-settings/settings-refusal.ts",
        "scripts/repository-settings/workflow-checks.ts",
        "scripts/process-runner.ts",
      ].toSorted(),
    );
    expect(
      files.filter((file) => file.startsWith("recorded-hits/")).toSorted(),
    ).toEqual([
      "recorded-hits/fallow-dead-code.json",
      "recorded-hits/fallow-duplicates.json",
      "recorded-hits/fallow-health.json",
      "recorded-hits/file-size.json",
    ]);
  });

  test("it copies tests/support/loopback-connect-probe.ts and Bootstrap writes it byte-identical to the starter kit", async () => {
    const files = await copiedFiles(KERNEL_RECIPE);
    expect(files).toContain("tests/support/loopback-connect-probe.ts");
    const { destination, request } = bootstrapFixture();
    await bootstrapRow(request);
    const copied = await readFile(
      join(destination, "tests/support/loopback-connect-probe.ts"),
      "utf8",
    );
    const starter = await readFile(
      join(ROOT, "tests/support/loopback-connect-probe.ts"),
      "utf8",
    );
    expect(copied).toBe(starter);
  });

  test("no file Bootstrap copies into a generated repository contains Nathan outside a repository address", async () => {
    const { destination, request } = bootstrapFixture();
    await bootstrapRow(request);
    const repositoryAddress =
      /(?:https?:\/\/github\.com\/|github:)?nathanvale\/[^\s"'`)\]]+/gi;
    const files = (await filesUnder(destination)).filter(
      (file) => !file.startsWith(".git/"),
    );
    const hits: string[] = [];
    for (const file of files) {
      const fullPath = join(destination, file);
      if (!lstatSync(fullPath).isFile()) continue;
      const content = await readFile(fullPath, "utf8");
      if (/nathan/i.test(content.replace(repositoryAddress, "")))
        hits.push(file);
    }
    expect(hits).toEqual([]);
  });
});

const probeFolder = ownedFolders();

async function compile(row: string) {
  const probe = probeFolder("recipe-compile-");
  writeFileSync(
    join(probe, "probe.ts"),
    `import { PIN_SETTINGS, type Recipe } from ${JSON.stringify(join(ROOT, "src/recipe.ts"))};\nexport const row: Recipe = ${row};\nexport const settings = PIN_SETTINGS;\n`,
  );
  writeFileSync(
    join(probe, "tsconfig.json"),
    JSON.stringify({
      extends: join(ROOT, "tsconfig.base.json"),
      compilerOptions: { typeRoots: [join(ROOT, "node_modules/@types")] },
      files: ["probe.ts"],
    }),
  );
  const run = await spawnBounded(
    [join(ROOT, "node_modules/.bin/tsc"), "--noEmit", "-p", "tsconfig.json"],
    { cwd: probe },
  );
  return {
    exit: run.exit,
    errors: [
      ...run.stdout.matchAll(/probe\.ts\((\d+),\d+\): error (TS\d+)/g),
    ].map(([, line, code]) => `line ${line}: ${code}`),
  };
}

describe("the type check on a recipe row", () => {
  test(
    "the control: a row with the Pin's settings compiles",
    async () => {
      expect(
        await compile(
          '{ pin: PIN_SETTINGS, copies: [], checkCommand: "bun run check" }',
        ),
      ).toEqual({ exit: 0, errors: [] });
    },
    processWatchdog(1),
  );

  test(
    "refuses a row without the Pin",
    async () => {
      expect(
        await compile(
          '{ copies: [{ from: "generated-repository/application", into: "." }], checkCommand: "bun run check" }',
        ),
      ).toEqual({ exit: 2, errors: ["line 2: TS2741"] });
    },
    processWatchdog(1),
  );

  test(
    "refuses a row whose Pin copies another folder's settings",
    async () => {
      expect(
        await compile(
          '{ pin: { from: "settings", into: "." }, copies: [], checkCommand: "bun run check" }',
        ),
      ).toEqual({ exit: 2, errors: ["line 2: TS2322"] });
    },
    processWatchdog(1),
  );
});

const carryOutFolders: string[] = [];

afterEach(async () => {
  await Promise.all(
    carryOutFolders
      .splice(0)
      .map((folder) => rm(folder, { force: true, recursive: true })),
  );
});

describe("Bootstrap carrying out a row", () => {
  test.each([
    {
      name: "a missing template source folder",
      path: "generated-repository/application",
      plant: "remove",
      code: "recipe_source_missing",
      message: "recipe folder is missing: generated-repository/application",
    },
    {
      name: "a missing template source file",
      path: "tests/support/test-folder.ts",
      plant: "remove",
      code: "recipe_source_missing",
      message: "recipe file is missing: tests/support/test-folder.ts",
    },
    {
      name: "a folder where a template source file belongs",
      path: "config/payload-rules.mjs",
      plant: "folder",
      code: "recipe_source_wrong_type",
      message: "recipe file is not a regular file: config/payload-rules.mjs",
    },
    {
      name: "a file where a template source folder belongs",
      path: "generated-repository/application",
      plant: "file",
      code: "recipe_source_wrong_type",
      message:
        "recipe folder is not a folder: generated-repository/application",
    },
  ])(
    "refuses $name before any file is copied",
    async ({ path, plant, code, message }) => {
      const template = testFolder("recipe-template-");
      carryOutFolders.push(template);
      for (const path of [
        "src",
        "kernel-pin.json",
        KERNEL_LOCKFILE,
        ...copiesOf(KERNEL_RECIPE).map(({ from }) => from),
      ])
        await cp(join(ROOT, path), join(template, path), { recursive: true });
      const planted = join(template, path);
      await rm(planted, { recursive: true });
      if (plant === "folder")
        await mkdir(join(planted, "planted"), { recursive: true });
      if (plant === "file") await writeFile(planted, "planted\n");
      expect(existsSync(planted)).toBe(plant !== "remove");
      const output = testFolder("recipe-out-");
      carryOutFolders.push(output);
      const parent = join(output, "nested");
      const destination = join(parent, "demo-app");

      const child = await spawnBounded(
        [
          process.execPath,
          "run",
          join(template, "src/bootstrap.ts"),
          "--destination",
          destination,
          "--source-packet",
          "/abs/packets/demo",
          "--json",
        ],
        {
          boundMilliseconds: bootstrapBound,
          processGroup: true,
          env: { ...process.env, KERNEL_REPOSITORY: siblingKernel() },
        },
      );

      expect({
        exitCode: child.exit,
        stdout: child.stdout,
        stderr: JSON.parse(child.stderr) as unknown,
      }).toEqual({
        exitCode: 1,
        stdout: "",
        stderr: {
          schemaVersion: 1,
          status: "refused",
          error: {
            code,
            message,
            repair: `run git restore ${path} in the template repository`,
            retrySafe: false,
          },
        },
      });
      expect(existsSync(parent)).toBe(false);
    },
    bootstrapTestTimeout,
  );
});
