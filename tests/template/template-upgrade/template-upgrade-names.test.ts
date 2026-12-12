import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { get_encoding } from "tiktoken";
import { fileSizeLimit } from "../../../scripts/check-file-size.ts";
import { recordedHitsFile } from "../../../scripts/glossary.ts";
import {
  ROOT,
  requireSuccess,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { commitIn, git, gitOutput } from "../../support/git-fixture.ts";
import { generatedCheckBound, processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();
const namesList = recordedHitsFile;
const ownerGlossary = [
  "# Owner glossary",
  "",
  "**Category**:",
  "A domain category.",
  "_Avoid_: kind; kernel (the kernel is the CLI core this",
  "package is built on)",
  "",
].join("\n");
const ownerMap = "# Glossary map\n\n[Owner](GLOSSARY.md)\n";

async function applyUpgrade(
  templateClone: string,
  targetCommit: string,
  repository: string,
) {
  const env = templateUpgradeEnv();
  const stdout = captureStream(process.stdout);
  const stderr = captureStream(process.stderr);
  const applied = await invokeTemplateUpgradeMain(
    stdout,
    stderr,
    ["apply", "--repository", repository, "--to", targetCommit, "--json"],
    { templateRoot: templateClone, env },
  );
  return { applied, env };
}

test(
  "upgrade apply records predating public-declaration hits, passes --against, and still refuses new declarations and hand-added hits",
  async () => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "predating-names-repo",
    );
    commitIn(repository, "add owner glossary and predating public names", {
      "GLOSSARY.md": ownerGlossary,
      "GLOSSARY-MAP.md": ownerMap,
      "src/thing.ts": [
        "export interface ThingKind {",
        "  readonly kind: string;",
        "}",
        "",
        'export const sampleThing: ThingKind = { kind: "a" };',
        "",
      ].join("\n"),
      "src/commands.ts":
        readFileSync(join(repository, "src/commands.ts"), "utf8") +
        '\nimport { sampleThing, type ThingKind } from "./thing.ts";\nconst sample: ThingKind = sampleThing;\nvoid sample;\n',
    });
    const repositoryHead = git(repository, "rev-parse", "HEAD");

    const { applied, env } = await applyUpgrade(
      templateClone,
      targetCommit,
      repository,
    );
    if (applied.exitCode !== 0)
      throw new Error(applied.stdout || applied.stderr);
    const result = JSON.parse(applied.stdout) as {
      status: string;
      branch: string;
    };
    expect(result.status).toBe("applied");

    git(repository, "checkout", "--quiet", result.branch);
    const recorded = JSON.parse(
      readFileSync(join(repository, namesList), "utf8"),
    ) as { hits: Record<string, unknown>[] };
    expect(recorded.hits).toEqual([
      {
        path: "src/thing.ts",
        word: "kind",
        declaration: "ThingKind",
        reason: expect.stringContaining(targetCommit.slice(0, 7)),
      },
      {
        path: "src/thing.ts",
        word: "kind",
        declaration: "ThingKind.kind",
        reason: expect.stringContaining(targetCommit.slice(0, 7)),
      },
      {
        path: "src/thing.ts",
        word: "kind",
        declaration: "sampleThing.kind",
        reason: expect.stringContaining(targetCommit.slice(0, 7)),
      },
    ]);
    for (const hit of recorded.hits) {
      expect(Object.hasOwn(hit, "approved")).toBe(false);
    }

    rmSync(join(repository, "node_modules"), { force: true, recursive: true });
    requireSuccess(
      await runIn(repository, ["install", "--frozen-lockfile"], env),
      "install upgraded dependencies on branch",
    );
    requireSuccess(
      await runIn(repository, ["run", "check"], env, generatedCheckBound),
      "upgraded check passes with recorded predating names",
    );
    requireSuccess(
      await runIn(
        repository,
        ["run", "check:names", "--against", repositoryHead],
        env,
      ),
      "check:names --against admits predating declarations without approved",
    );

    write(
      repository,
      "src/thing.ts",
      [
        "export interface ThingKind {",
        "  readonly kind: string;",
        "}",
        "",
        "export interface AddedKind {",
        "  readonly label: string;",
        "}",
        "",
        'export const sampleThing: ThingKind = { kind: "a" };',
        "",
      ].join("\n"),
    );
    git(repository, "add", "--", "src/thing.ts");
    const stagedRefusal = await runIn(
      repository,
      ["run", "check:names", "--staged"],
      env,
    );
    expect(
      stagedRefusal.exitCode,
      `${stagedRefusal.stderr}${stagedRefusal.stdout}`,
    ).toBe(1);
    expect(stagedRefusal.stderr).toContain("AddedKind");
    expect(stagedRefusal.stderr).toContain('"kind"');

    write(
      repository,
      namesList,
      JSON.stringify(
        {
          hits: [
            ...recorded.hits,
            {
              path: "src/thing.ts",
              word: "kind",
              declaration: "AddedKind",
              reason: "hand-added for new declaration",
            },
          ],
        },
        null,
        2,
      ) + "\n",
    );
    const wideningRefusal = await runIn(
      repository,
      ["run", "check:names", "--against", repositoryHead],
      env,
    );
    expect(
      wideningRefusal.exitCode,
      `${wideningRefusal.stderr}${wideningRefusal.stdout}`,
    ).toBe(1);
    expect(wideningRefusal.stderr).toContain("AddedKind");
    expect(wideningRefusal.stderr).toContain("so this change widens what");
  },
  processWatchdog(12, 1),
);

test(
  "upgrade apply leaves recorded-hits.json byte-identical to the template when there is no predating hit",
  async () => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "clean-names-repo",
    );

    const { applied } = await applyUpgrade(
      templateClone,
      targetCommit,
      repository,
    );
    if (applied.exitCode !== 0)
      throw new Error(applied.stdout || applied.stderr);
    const result = JSON.parse(applied.stdout) as {
      status: string;
      branch: string;
    };
    expect(result.status).toBe("applied");
    expect(gitOutput(repository, "show", `${result.branch}:${namesList}`)).toBe(
      readFileSync(
        join(
          ROOT,
          "generated-repository/settings/recorded-hits/names-check.json",
        ),
        "utf8",
      ),
    );
  },
  processWatchdog(12),
);

test(
  "upgrade apply keeps existing owner recorded-hits.json entries and adds only missing predating hits",
  async () => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "existing-hits-repo",
    );
    const ownerEntry = {
      path: "src/thing.ts",
      word: "kind",
      declaration: "ThingKind",
      reason: "owner kept this entry",
    };
    commitIn(repository, "add owner glossary, existing hit and second hit", {
      "GLOSSARY.md": ownerGlossary,
      "GLOSSARY-MAP.md": ownerMap,
      [namesList]: `${JSON.stringify({ hits: [ownerEntry] }, null, 2)}\n`,
      "src/thing.ts": [
        "export interface ThingKind {",
        "  readonly kind: string;",
        "}",
        "",
        'export const sampleThing: ThingKind = { kind: "a" };',
        "",
      ].join("\n"),
      "src/commands.ts":
        readFileSync(join(repository, "src/commands.ts"), "utf8") +
        '\nimport { sampleThing, type ThingKind } from "./thing.ts";\nconst sample: ThingKind = sampleThing;\nvoid sample;\n',
    });

    const { applied } = await applyUpgrade(
      templateClone,
      targetCommit,
      repository,
    );
    if (applied.exitCode !== 0)
      throw new Error(applied.stdout || applied.stderr);
    const result = JSON.parse(applied.stdout) as {
      status: string;
      branch: string;
    };
    expect(result.status).toBe("applied");

    const recorded = JSON.parse(
      gitOutput(repository, "show", `${result.branch}:${namesList}`),
    ) as { hits: Record<string, unknown>[] };
    expect(recorded.hits).toEqual([
      ownerEntry,
      {
        path: "src/thing.ts",
        word: "kind",
        declaration: "ThingKind.kind",
        reason: expect.stringContaining(targetCommit.slice(0, 7)),
      },
      {
        path: "src/thing.ts",
        word: "kind",
        declaration: "sampleThing.kind",
        reason: expect.stringContaining(targetCommit.slice(0, 7)),
      },
    ]);
  },
  processWatchdog(12),
);

test(
  "upgrade apply succeeds when predating public-declaration hits make recorded-hits.json exceed 5000 tokens",
  async () => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "oversized-recorded-hits-repo",
    );
    const groups = ["Alpha", "Beta", "Gamma", "Delta"];
    const fieldCount = 22;
    const files: Record<string, string> = {
      "GLOSSARY.md": ownerGlossary,
      "GLOSSARY-MAP.md": ownerMap,
    };
    const imports: string[] = [];
    for (const [fileIndex, group] of groups.entries()) {
      const fields = Array.from(
        { length: fieldCount },
        (_, index) => `kind${group}${String.fromCharCode(65 + index)}`,
      );
      const typeName = `ThingKind${group}`;
      const valueName = `sampleThing${group}`;
      files[`src/thing-${fileIndex}.ts`] = [
        `export interface ${typeName} {`,
        ...fields.map((field) => `  readonly ${field}: string;`),
        "}",
        "",
        `export const ${valueName}: ${typeName} = {`,
        ...fields.map((field) => `  ${field}: "${group.toLowerCase()}",`),
        "};",
        "",
      ].join("\n");
      imports.push(
        `import { ${valueName}, type ${typeName} } from "./thing-${fileIndex}.ts";`,
        `const sample${group}: ${typeName} = ${valueName};`,
        `void sample${group};`,
      );
    }
    files["src/commands.ts"] =
      `${readFileSync(join(repository, "src/commands.ts"), "utf8")}\n${imports.join("\n")}\n`;
    commitIn(
      repository,
      "add owner glossary and many predating public names",
      files,
    );

    const { applied } = await applyUpgrade(
      templateClone,
      targetCommit,
      repository,
    );
    if (applied.exitCode !== 0)
      throw new Error(applied.stdout || applied.stderr);
    const result = JSON.parse(applied.stdout) as {
      status: string;
      branch: string;
    };
    expect(result.status).toBe("applied");

    const recordedText = gitOutput(
      repository,
      "show",
      `${result.branch}:${namesList}`,
    );
    const encoding = get_encoding("o200k_base");
    try {
      expect(encoding.encode_ordinary(recordedText).length).toBeGreaterThan(
        fileSizeLimit,
      );
    } finally {
      encoding.free();
    }
    const recorded = JSON.parse(recordedText) as { hits: unknown[] };
    expect(recorded.hits.length).toBe(groups.length * (1 + fieldCount * 2));
  },
  processWatchdog(12),
);

test(
  "upgrading a one-package fixture across the Names check data move puts the three files in their new homes, leaves nothing under tests/template/, and passes check:names",
  async () => {
    const movedFiles = [
      {
        before: "tests/template/names-check/public-surface.json",
        after: "public-surface.json",
      },
      {
        before: "tests/template/names-check/recorded-hits.json",
        after: "recorded-hits/names-check.json",
      },
      {
        before: "tests/template/names-check/recorded-unused-terms.json",
        after: "recorded-hits/unused-terms.json",
      },
    ] as const;

    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "e6ea0322");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "names-move-repo",
    );
    const ownerHit = {
      path: "docs/legacy-kind.md",
      word: "kind",
      reason: "recorded before move",
    };
    const ownerUnusedTerm = {
      term: "Category",
      reason: "planned term before move",
      ticket: "MAG-323",
    };
    commitIn(repository, "record owner names-check entries before move", {
      "GLOSSARY.md": ownerGlossary,
      "GLOSSARY-MAP.md": ownerMap,
      "docs/legacy-kind.md": "Legacy note.\n",
      "tests/template/names-check/recorded-hits.json": `${JSON.stringify({ hits: [ownerHit] }, null, 2)}\n`,
      "tests/template/names-check/recorded-unused-terms.json": `${JSON.stringify({ terms: [ownerUnusedTerm] }, null, 2)}\n`,
    });
    const repositoryHead = git(repository, "rev-parse", "HEAD");

    const { applied, env } = await applyUpgrade(
      templateClone,
      targetCommit,
      repository,
    );
    if (applied.exitCode !== 0)
      throw new Error(applied.stdout || applied.stderr);
    const result = JSON.parse(applied.stdout) as {
      status: string;
      branch: string;
    };
    expect(result.status).toBe("applied");

    git(repository, "checkout", "--quiet", result.branch);
    for (const { before, after } of movedFiles) {
      expect(existsSync(join(repository, after))).toBe(true);
      expect(existsSync(join(repository, before))).toBe(false);
    }
    expect(gitOutput(repository, "ls-files", "tests/template")).toBe("");
    expect(existsSync(join(repository, "tests/template"))).toBe(false);

    const movedHits = JSON.parse(
      readFileSync(join(repository, "recorded-hits/names-check.json"), "utf8"),
    ) as { hits: unknown[] };
    expect(movedHits.hits).toContainEqual(ownerHit);

    const movedUnused = JSON.parse(
      readFileSync(join(repository, "recorded-hits/unused-terms.json"), "utf8"),
    ) as { terms: unknown[] };
    expect(movedUnused.terms).toContainEqual(ownerUnusedTerm);

    requireSuccess(
      await runIn(repository, ["run", "check:names", "--staged"], env),
      "check:names --staged after move",
    );
    requireSuccess(
      await runIn(
        repository,
        ["run", "check:names", "--against", repositoryHead],
        env,
      ),
      "check:names --against after move",
    );
    expect(existsSync(join(repository, "tests/template"))).toBe(false);
  },
  processWatchdog(12),
);
