import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  linkSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { rewriteExpectMessages } from "../../../generated-repository/scripts/rewrites/expect-messages.ts";
import { repositoryNamePaths } from "../../../scripts/public-surface.ts";
import { labelRefusals, rangeCommits } from "../../../src/commits/labels.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import {
  bundleEntry,
  bundleOutput,
  bundleRepository,
  runScript,
} from "../../support/bundles-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();

function stageGeneratedScripts(root: string): string {
  const scriptsDir = join(root, "scripts");
  mkdirSync(scriptsDir, { recursive: true });
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ["generated-repository/scripts/branch-changes.ts", "branch-changes.ts"],
    [
      "generated-repository/scripts/skip-branch-gates.ts",
      "skip-branch-gates.ts",
    ],
    [
      "generated-repository/scripts/check-template-owned-paths.ts",
      "check-template-owned-paths.ts",
    ],
    ["generated-repository/scripts/root-file.ts", "root-file.ts"],
    [
      "generated-repository/scripts/pointer-skill-pin.ts",
      "pointer-skill-pin.ts",
    ],
    ["generated-repository/scripts/refusal-entry.ts", "refusal-entry.ts"],
    ["scripts/git-environment.ts", "git-environment.ts"],
    ["scripts/kernel-pin.ts", "kernel-pin.ts"],
    ["src/shared/pointer-skill.ts", "pointer-skill.ts"],
  ];
  for (const [from, into] of pairs)
    cpSync(join(ROOT, from), join(scriptsDir, into));
  return scriptsDir;
}

describe("Part 2: symlink-proof O_NOFOLLOW I/O and AST rewrite safety", () => {
  test("build-bundles refuses a hard-linked output without touching the linked target", async () => {
    const parent = folder("bundles-hardlink-");
    const root = bundleRepository(join(parent, "repo"), {
      bundles: { [bundleOutput]: bundleEntry },
    });
    const external = join(parent, "external.mjs");
    writeFileSync(external, "original-content\n");
    mkdirSync(join(root, "tools/greeting/dist"), { recursive: true });
    linkSync(external, join(root, bundleOutput));
    const run = await runScript(root, "build:bundles");
    expect(run.exit, run.stderr).toBe(2);
    expect(run.stderr).toContain("hard links");
    expect(run.stderr).toContain("Repair:");
    expect(readFileSync(external, "utf8")).toBe("original-content\n");
  });

  test("expect-messages refuses symlinks and hard links, retains file mode, and fails closed on tsconfig/syntax errors", () => {
    const root = folder("expect-messages-safety-");
    const tsconfig = {
      compilerOptions: {
        strict: true,
        types: [],
        lib: ["ESNext", "DOM"],
        target: "ESNext",
        module: "Preserve",
        moduleResolution: "bundler",
        noEmit: true,
      },
      include: ["tests/**/*.ts"],
    };
    write(root, "tsconfig.json", JSON.stringify(tsconfig));
    const baseSource = [
      "declare function expect(value: unknown, message?: string): { toBe(expected: unknown): void };",
      "declare const run: { exitCode: number; stderr: string };",
      "expect(run.exitCode).toBe(0);",
    ].join("\n");

    const modeFile = join(root, "tests/mode.test.ts");
    write(root, "tests/mode.test.ts", `${baseSource}\n`);
    chmodSync(modeFile, 0o750);
    const okRun = rewriteExpectMessages(["tests/mode.test.ts"], root);
    expect(okRun.code, okRun.stderr).toBe(0);
    expect(statSync(modeFile).mode & 0o777).toBe(0o750);
    expect(readFileSync(modeFile, "utf8")).toContain(
      "expect(run.exitCode, run.stderr).toBe(0);",
    );

    const outside = join(folder("expect-outside-"), "linked.test.ts");
    writeFileSync(outside, `${baseSource}\n`);
    linkSync(outside, join(root, "tests/hardlinked.test.ts"));
    const hardlinkRun = rewriteExpectMessages(
      ["tests/hardlinked.test.ts"],
      root,
    );
    expect(hardlinkRun.code, hardlinkRun.stderr).toBe(2);
    expect(hardlinkRun.stderr).toContain("hard links");
    expect(hardlinkRun.stderr).toContain("Repair:");
    expect(readFileSync(outside, "utf8")).toBe(`${baseSource}\n`);

    symlinkSync(outside, join(root, "tests/symlinked.test.ts"));
    const symlinkRun = rewriteExpectMessages(["tests/symlinked.test.ts"], root);
    expect(symlinkRun.code, symlinkRun.stderr).toBe(2);
    expect(symlinkRun.stderr).toContain("symbolic link");
    expect(symlinkRun.stderr).toContain("Repair:");

    const cleanFile = join(root, "tests/clean.test.ts");
    write(root, "tests/clean.test.ts", `${baseSource}\n`);
    write(root, "tests/broken.test.ts", "const x = (;\n");
    const syntaxRun = rewriteExpectMessages(
      ["tests/clean.test.ts", "tests/broken.test.ts"],
      root,
    );
    expect(syntaxRun.code, syntaxRun.stderr).toBe(2);
    expect(syntaxRun.stderr).toContain("syntax errors");
    expect(syntaxRun.stderr).toContain("Repair:");
    expect(readFileSync(cleanFile, "utf8")).toBe(`${baseSource}\n`);

    write(
      root,
      "tests/leftover.test.ts",
      [
        "declare function expect(value: unknown, message?: string): { toBe(expected: unknown): void };",
        "declare const quiet: { exitCode: number };",
        "expect(quiet.exitCode).toBe(0);",
      ].join("\n"),
    );
    const leftoverRun = rewriteExpectMessages(["tests/leftover.test.ts"], root);
    expect(leftoverRun.code, leftoverRun.stderr).toBe(1);
    expect(leftoverRun.stderr).toContain("Repair:");

    write(
      root,
      "tsconfig.json",
      JSON.stringify({ compilerOptions: { target: "NO_SUCH_TARGET" } }),
    );
    const badConfigRun = rewriteExpectMessages(["tests/clean.test.ts"], root);
    expect(badConfigRun.code, badConfigRun.stderr).toBe(2);
    expect(badConfigRun.stderr).toContain("configuration errors");
    expect(badConfigRun.stderr).toContain("Repair:");
  });
});

describe("Part 3: subprocess bounds, branch validation, and commit labels", () => {
  test("branchChanges refuses invalid base and head revisions and accepts injected env", async () => {
    const repo = folder("branch-validation-");
    const scriptsDir = stageGeneratedScripts(repo);
    const raw: unknown = await import(join(scriptsDir, "branch-changes.ts"));
    const branchChanges = Reflect.get(
      Object(raw),
      "branchChanges",
    ) as (request: {
      readonly root: string;
      readonly base: string;
      readonly head?: string;
      readonly rerun: string;
      readonly env?: Readonly<Record<string, string | undefined>>;
    }) => { readonly changedPaths: readonly string[] };
    initRepository(repo);
    commitIn(repo, "chore: base", { "a.txt": "1\n" });
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    const env = { ...inherited(), ...gitEnv };
    const rerun = "bun run check";
    expect(() =>
      branchChanges({ root: repo, base: "--exec=bad", rerun, env }),
    ).toThrow(/Invalid base revision.*Repair:/);
    expect(() =>
      branchChanges({
        root: repo,
        base: "origin/main",
        head: "--bad-head",
        rerun,
        env,
      }),
    ).toThrow(/Invalid head revision.*Repair:/);
    expect(
      branchChanges({ root: repo, base: "origin/main", rerun, env })
        .changedPaths,
    ).toEqual([]);
  });

  test("skipBranchGatesNotice fails closed (does not skip) on invalid base revision", async () => {
    const repo = folder("skip-branch-validation-");
    const scriptsDir = stageGeneratedScripts(repo);
    const raw: unknown = await import(join(scriptsDir, "skip-branch-gates.ts"));
    const skipBranchGatesNotice = Reflect.get(
      Object(raw),
      "skipBranchGatesNotice",
    ) as (
      root: string,
      env: Readonly<Record<string, string | undefined>>,
    ) => string | undefined;
    initRepository(repo);
    commitIn(repo, "chore: base", { "a.txt": "1\n" });
    expect(
      skipBranchGatesNotice(repo, {
        ...inherited(),
        ...gitEnv,
        BASE: "--not-a-rev",
      }),
    ).toBeUndefined();
  });

  test("rangeCommits handles merge commits cleanly: normal merges pass and test-labelled merges touching src fail", () => {
    const repo = folder("merge-commit-labels-");
    initRepository(repo);
    const base = commitIn(repo, "chore: base", {
      "src/a.ts": "export const a = 1;\n",
      "tests/a.test.ts": "a\n",
    });
    git(repo, "checkout", "-b", "feature");
    commitIn(repo, "fix: update src on feature", {
      "src/a.ts": "export const a = 2;\n",
    });
    git(repo, "checkout", "-");
    commitIn(repo, "test: update test on main", {
      "tests/a.test.ts": "a2\n",
    });
    git(repo, "merge", "--no-ff", "feature", "-m", "test: merge feature");
    const commits = rangeCommits(repo, base.sha, "HEAD");
    const refusals = labelRefusals(commits);
    expect(refusals.some((r) => r.subject === "test: merge feature")).toBe(
      true,
    );
    expect(
      refusals.find((r) => r.subject === "test: merge feature")?.nonTestPaths,
    ).toEqual(["src/a.ts"]);
  });

  test("check-commit-labels refuses a trailing --message-file with no value with cause and Repair", async () => {
    const repo = folder("trailing-message-file-");
    initRepository(repo);
    mkdirSync(join(repo, "scripts/commit-labels"), { recursive: true });
    cpSync(
      join(ROOT, "generated-repository/scripts/check-commit-labels.ts"),
      join(repo, "scripts/check-commit-labels.ts"),
    );
    cpSync(
      join(ROOT, "generated-repository/scripts/refusal-entry.ts"),
      join(repo, "scripts/refusal-entry.ts"),
    );
    cpSync(
      join(ROOT, "src/commits/labels.ts"),
      join(repo, "scripts/commit-labels/labels.ts"),
    );
    cpSync(
      join(ROOT, "scripts/git-environment.ts"),
      join(repo, "scripts/git-environment.ts"),
    );
    const run = await spawnBounded(
      [process.execPath, "scripts/check-commit-labels.ts", "--message-file"],
      { cwd: repo, env: { ...inherited(), ...gitEnv } },
    );
    expect(run.exit, run.stderr).toBe(2);
    expect(run.stderr).toContain("--message-file requires a path argument");
    expect(run.stderr).toContain("Repair:");
  });
});

describe("Part 4: manifest, public-surface, template-owned-paths, and gated-path checks", () => {
  test("ownedEntries enforces one condition per guard", async () => {
    const scriptsDir = stageGeneratedScripts(folder("owned-entries-"));
    const raw: unknown = await import(
      join(scriptsDir, "check-template-owned-paths.ts")
    );
    const ownedEntries = Reflect.get(Object(raw), "ownedEntries") as (
      text: string | undefined,
    ) => {
      readonly kind: string;
      readonly entries?: unknown;
    };
    expect(ownedEntries(undefined)).toEqual({ kind: "missing" });
    expect(ownedEntries("{bad")).toMatchObject({ kind: "malformed" });
    expect(ownedEntries("null")).toMatchObject({ kind: "malformed" });
    expect(ownedEntries("[]")).toMatchObject({ kind: "malformed" });
    expect(ownedEntries('"str"')).toMatchObject({ kind: "malformed" });
    expect(ownedEntries("{}")).toEqual({ kind: "missing" });
    expect(ownedEntries('{"templateOwnedPaths":null}')).toMatchObject({
      kind: "malformed",
    });
    expect(ownedEntries('{"templateOwnedPaths":[]}')).toMatchObject({
      kind: "malformed",
    });
    expect(ownedEntries('{"templateOwnedPaths":"bad"}')).toMatchObject({
      kind: "malformed",
    });
    expect(ownedEntries('{"templateOwnedPaths":{"a":1}}')).toEqual({
      kind: "invalid",
      entries: [{ path: "a", type: "number" }],
    });
    const valid = ownedEntries('{"templateOwnedPaths":{"a":"100644 abc"}}');
    expect(valid.kind).toBe("read");
  });

  test("checkTemplateOwnedPaths fails closed on malformed mergeBase public-surface.json and .template.json, and allows legacy base without templateOwnedPaths", async () => {
    const repo = folder("template-owned-malformed-");
    const scriptsDir = stageGeneratedScripts(repo);
    const raw: unknown = await import(
      join(scriptsDir, "check-template-owned-paths.ts")
    );
    const checkTemplateOwnedPaths = Reflect.get(
      Object(raw),
      "checkTemplateOwnedPaths",
    ) as (options: {
      readonly root?: string;
      readonly base?: string;
      readonly argv?: readonly string[];
      readonly env?: Readonly<Record<string, string | undefined>>;
      readonly writeStderr?: (text: string) => void;
    }) => number;
    initRepository(repo);
    commitIn(repo, "chore: legacy base", {
      "public-surface.json": JSON.stringify({
        exports: ["src/**/*.ts"],
        consumedExports: [],
        importers: [],
      }),
      ".template.json": JSON.stringify({ templateRevision: "rev-1" }),
      "package.json": JSON.stringify({ name: "demo", private: true }),
    });
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(
      repo,
      "public-surface.json",
      JSON.stringify({
        exports: ["src/**/*.ts"],
        consumedExports: [],
        importers: [],
        templateOwnedPaths: {},
      }),
    );

    const stderrLegacy: string[] = [];
    const legacyCode = checkTemplateOwnedPaths({
      root: repo,
      base: "origin/main",
      argv: [],
      env: { ...inherited(), ...gitEnv },
      writeStderr: (text) => stderrLegacy.push(text),
    });
    expect(legacyCode, stderrLegacy.join("")).toBe(0);

    write(repo, ".template.json", JSON.stringify({ templateRevision: "" }));
    const stderrStamp: string[] = [];
    const stampCode = checkTemplateOwnedPaths({
      root: repo,
      base: "origin/main",
      argv: [],
      env: { ...inherited(), ...gitEnv },
      writeStderr: (text) => stderrStamp.push(text),
    });
    expect(stampCode, stderrStamp.join("")).toBe(1);
    expect(stderrStamp.join("")).toContain(".template.json is malformed");
    expect(stderrStamp.join("")).toContain("Repair:");

    write(
      repo,
      ".template.json",
      JSON.stringify({ templateRevision: "rev-1" }),
    );
    commitIn(repo, "chore: malformed base surface", {
      "public-surface.json": JSON.stringify({
        exports: ["src/**/*.ts"],
        consumedExports: [],
        importers: [],
        templateOwnedPaths: null,
      }),
    });
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    write(
      repo,
      "public-surface.json",
      JSON.stringify({
        exports: ["src/**/*.ts"],
        consumedExports: [],
        importers: [],
        templateOwnedPaths: {},
      }),
    );
    const stderrBase: string[] = [];
    const baseCode = checkTemplateOwnedPaths({
      root: repo,
      base: "origin/main",
      argv: [],
      env: { ...inherited(), ...gitEnv },
      writeStderr: (text) => stderrBase.push(text),
    });
    expect(baseCode, stderrBase.join("")).toBe(1);
    expect(stderrBase.join("")).toContain("public-surface.json at");
    expect(stderrBase.join("")).toContain("Repair:");
  });

  test("public-surface contentPathsAt fails closed on invalid Git revision", () => {
    const repo = folder("public-surface-git-fail-");
    initRepository(repo);
    commitIn(repo, "chore: base", { "a.ts": "export const a = 1;\n" });
    expect(() =>
      repositoryNamePaths(repo, false, ["a.ts"], "no-such-revision-xyz"),
    ).toThrow(/git ls-tree.*Repair:/);
  });

  test("check-gated-paths refuses array changesets field and checks major Action: even when no gated path changed", async () => {
    const repo = folder("gated-paths-checks-");
    initRepository(repo);
    mkdirSync(join(repo, "scripts"), { recursive: true });
    for (const [from, into] of [
      [
        "generated-repository/scripts/check-gated-paths.ts",
        "scripts/check-gated-paths.ts",
      ],
      [
        "generated-repository/scripts/branch-changes.ts",
        "scripts/branch-changes.ts",
      ],
      [
        "generated-repository/scripts/refusal-entry.ts",
        "scripts/refusal-entry.ts",
      ],
      ["scripts/git-environment.ts", "scripts/git-environment.ts"],
      ["scripts/package-lister.ts", "scripts/package-lister.ts"],
    ] as const)
      cpSync(join(ROOT, from), join(repo, into));
    symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
    commitIn(repo, "chore: base", {
      "package.json": JSON.stringify({
        name: "demo",
        private: true,
        changesets: {},
      }),
      ".changeset/config.json": JSON.stringify({
        $schema: "https://unpkg.com/@changesets/config@3.0.0/schema.json",
        changelog: false,
        commit: false,
        fixed: [],
        linked: [],
        access: "restricted",
        baseBranch: "main",
        updateInternalDependencies: "patch",
        ignore: [],
      }),
      "README.md": "hello\n",
    });
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");

    write(repo, "README.md", "hello updated\n");
    write(
      repo,
      ".changeset/breaking.md",
      '---\n"demo": major\n---\n\nBreak something.\n',
    );
    git(repo, "add", "README.md", ".changeset/breaking.md");
    const majorRun = await spawnBounded(
      [process.execPath, "scripts/check-gated-paths.ts"],
      { cwd: repo, env: { ...inherited(), ...gitEnv } },
    );
    expect(majorRun.exit, majorRun.stderr).toBe(1);
    expect(majorRun.stderr).toContain('starts with "Action: "');
    expect(majorRun.stderr).toContain("Repair:");

    write(
      repo,
      "package.json",
      JSON.stringify({ name: "demo", private: true, changesets: [] }),
    );
    git(repo, "add", "package.json");
    const arrayRun = await spawnBounded(
      [process.execPath, "scripts/check-gated-paths.ts"],
      { cwd: repo, env: { ...inherited(), ...gitEnv } },
    );
    expect(arrayRun.exit, arrayRun.stderr).toBe(1);
    expect(arrayRun.stderr).toContain("package.json changesets is []");
    expect(arrayRun.stderr).toContain("Repair:");
  });
});
