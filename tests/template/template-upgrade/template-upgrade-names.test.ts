import { expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  ROOT,
  requireSuccess,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { commitIn, git, gitOutput } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();
const namesList = "tests/template/names-check/recorded-hits.json";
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
        '\nimport { sampleThing } from "./thing.ts";\nvoid sampleThing;\n',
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
      await runIn(repository, ["run", "check"], env),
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
    expect(stagedRefusal.exitCode).toBe(1);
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
    expect(wideningRefusal.exitCode).toBe(1);
    expect(wideningRefusal.stderr).toContain("AddedKind");
    expect(wideningRefusal.stderr).toContain("so this change widens what");
  },
  processWatchdog(12),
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
          "generated-repository/application/tests/template/names-check/recorded-hits.json",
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
        '\nimport { sampleThing } from "./thing.ts";\nvoid sampleThing;\n',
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
