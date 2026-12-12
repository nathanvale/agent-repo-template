import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { isGatedPath } from "../../../scripts/package-lister.ts";
import { isGatedTemplatePath } from "../../../src/changesets/rules.ts";
import {
  generatedGateRepository,
  ROOT,
  runGeneratedGate,
  templateGateFixture,
  writeFileTree,
} from "../../support/changesets-gate-fixture.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import {
  recordedGitEnvironment,
  hardenedGitEnvironment,
} from "../../support/recorded-git-environment-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const {
  folder,
  createTemplateFixtureRepo,
  resetFixture,
  runTemplateGate,
  checkTemplateGate,
} = templateGateFixture();
const output = (run: { stderr: string; stdout: string }) =>
  `${run.stderr}${run.stdout}`;

type ChangesetConfig = {
  readonly changedFilePatterns?: readonly string[];
};

function readPatterns(relativePath: string): readonly string[] {
  const parsed = JSON.parse(
    readFileSync(join(ROOT, relativePath), "utf8"),
  ) as ChangesetConfig;
  return parsed.changedFilePatterns ?? [];
}

function matchesAnyPattern(
  patterns: readonly string[],
  candidate: string,
): boolean {
  return patterns.some((pattern) => {
    const glob = new Bun.Glob(pattern);
    return glob.match(candidate);
  });
}

function createGeneratedFixtureRepo(): {
  readonly repo: string;
  readonly baseSha: string;
} {
  const repo = folder("check-gated-generated-");
  const baseSha = generatedGateRepository(repo, {
    "package.json": JSON.stringify({ name: "demo-app", version: "0.0.0" }),
    "README.md": "# Demo\n",
    "src/cli.ts": "export const cli = 1;\n",
    "tests/cli.test.ts": "export const ok = true;\n",
  });
  return { repo, baseSha };
}

describe("changedFilePatterns and script predicate parity", () => {
  test("every changedFilePatterns entry in .changeset/config.json matches isGatedTemplatePath and vice versa", () => {
    const patterns = readPatterns(".changeset/config.json");
    expect(patterns.length).toBeGreaterThan(0);

    const sampleCandidates = [
      ...patterns.map((pattern) =>
        pattern.endsWith("/**")
          ? `${pattern.slice(0, -3)}/nested/file.ts`
          : pattern,
      ),
      "generated-repository/.dot",
      "generated-repository/café.txt",
      "generated-repository/bun.lock",
      "kernel-pin.json",
      "config/anti-slop-bindings.mjs",
      "config/anti-slop-rules.mjs",
      "config/anti-slop-type-rules.mjs",
      "config/expect-rules.mjs",
      "config/payload-rules.mjs",
      "config/platform-rules.mjs",
      "config/template-rules.mjs",
      "tests/support/test-folder.ts",
      "src/bootstrap/bootstrap.ts",
      "src/bootstrap/arguments.ts",
      "src/bootstrap/destination.ts",
      "src/pin/pin.ts",
      "src/shared/recipe.ts",
      "src/shared/token-substitution.ts",
      "README.md",
      "package.json",
      "docs/template-upgrade.md",
      "scripts/check-gated-paths.ts",
      "src/template-upgrade.ts",
      "config/other.mjs",
      "tests/support/git-fixture.ts",
    ];

    for (const candidate of sampleCandidates) {
      expect([candidate, isGatedTemplatePath(candidate)]).toEqual([
        candidate,
        matchesAnyPattern(patterns, candidate),
      ]);
    }
  });

  test("every changedFilePatterns entry in generated-repository/changeset/config.json matches generated script predicate and vice versa", () => {
    const patterns = readPatterns("generated-repository/changeset/config.json");
    const scriptText = readFileSync(
      join(ROOT, "generated-repository/scripts/check-gated-paths.ts"),
      "utf8",
    );
    expect(scriptText).toContain(
      'import { isGatedPath, listWorkspacePackages } from "./package-lister.ts";',
    );
    expect(scriptText).toContain(
      ".filter((path) => isGatedPath(path, packages));",
    );
    const isGeneratedGated = (candidate: string) =>
      isGatedPath(candidate, ["."]);

    const sampleCandidates = [
      "package.json",
      "src/cli.ts",
      "src/nested/file.ts",
      "src/.e.ts",
      "src/café.ts",
      "README.md",
      "tests/cli.test.ts",
      "scripts/check-gated-paths.ts",
      "src-other/file.ts",
      "nested/package.json",
    ];

    for (const candidate of sampleCandidates) {
      expect([candidate, isGeneratedGated(candidate)]).toEqual([
        candidate,
        matchesAnyPattern(patterns, candidate),
      ]);
    }
  });
});

describe("changesets gate", () => {
  test(
    "refuses unnoted gated edits, rename-out, dot-files, non-ASCII, index-only masked edits, and working-tree masked reverts, while admitting non-gated edits and added changesets",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();

      resetFixture(repo, baseSha);
      commitIn(repo, "edit gated path", {
        "generated-repository/application/src/cli.ts":
          "export const cli = 2;\n",
      });
      const unnoted = await checkTemplateGate(repo, "origin/main");
      expect(unnoted.code, output(unnoted)).toBe(3);
      expect(unnoted.stderr).toContain(
        'This branch changes 1 gated path(s) (first: "generated-repository/application/src/cli.ts") and adds no changeset. Repair:',
      );

      commitIn(repo, "add empty changeset", {
        ".changeset/empty-change.md": "---\n---\n\n",
      });
      const emptyChangeset = await checkTemplateGate(repo, "origin/main");
      expect(emptyChangeset.code, output(emptyChangeset)).toBe(0);

      resetFixture(repo, baseSha);
      commitIn(repo, "non-gated edit", { "README.md": "# Updated\n" });
      const nonGated = await checkTemplateGate(repo, "origin/main");
      expect(nonGated.code, output(nonGated)).toBe(0);

      resetFixture(repo, baseSha);
      mkdirSync(join(repo, "moved"), { recursive: true });
      git(
        repo,
        "mv",
        "generated-repository/application/src/cli.ts",
        "moved/cli.ts",
      );
      git(repo, "commit", "--quiet", "-m", "rename out");
      const renamedOut = await checkTemplateGate(repo, "origin/main");
      expect(renamedOut.code, output(renamedOut)).toBe(3);
      expect(renamedOut.stderr).toContain(
        'gated path(s) (first: "generated-repository/application/src/cli.ts")',
      );

      resetFixture(repo, baseSha);
      commitIn(repo, "dot-file", { "generated-repository/.dot": "x\n" });
      const dotFile = await checkTemplateGate(repo, "origin/main");
      expect(dotFile.code, output(dotFile)).toBe(3);
      expect(dotFile.stderr).toContain(
        'gated path(s) (first: "generated-repository/.dot")',
      );

      resetFixture(repo, baseSha);
      commitIn(repo, "non-ascii", { "generated-repository/café.txt": "x\n" });
      const nonAscii = await checkTemplateGate(repo, "origin/main");
      expect(nonAscii.code, output(nonAscii)).toBe(3);
      expect(nonAscii.stderr).toContain(
        'gated path(s) (first: "generated-repository/café.txt")',
      );

      resetFixture(repo, baseSha);
      writeFileTree(repo, {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
      });
      git(repo, "add", "--", "src/shared/recipe.ts");
      writeFileTree(repo, {
        "src/shared/recipe.ts": "export const recipe = 1;\n",
      });
      const stagedMasked = await checkTemplateGate(repo, "origin/main");
      expect(stagedMasked.code, output(stagedMasked)).toBe(3);
      expect(stagedMasked.stderr).toContain(
        'gated path(s) (first: "src/shared/recipe.ts")',
      );

      resetFixture(repo, baseSha);
      commitIn(repo, "committed gated edit", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
      });
      writeFileTree(repo, {
        "src/shared/recipe.ts": "export const recipe = 1;\n",
      });
      const workingTreeMasked = await checkTemplateGate(repo, "origin/main");
      expect(workingTreeMasked.code, output(workingTreeMasked)).toBe(3);
      expect(workingTreeMasked.stderr).toContain(
        'gated path(s) (first: "src/shared/recipe.ts")',
      );
      git(repo, "add", "--", "src/shared/recipe.ts");
      const stagedAndWorkingTreeMasked = await checkTemplateGate(
        repo,
        "origin/main",
      );
      expect(
        stagedAndWorkingTreeMasked.code,
        output(stagedAndWorkingTreeMasked),
      ).toBe(3);
      expect(stagedAndWorkingTreeMasked.stderr).toContain(
        'gated path(s) (first: "src/shared/recipe.ts")',
      );

      const unknownFlag = await runTemplateGate(repo, ["--unknown", "x"]);
      expect(unknownFlag.code, output(unknownFlag)).toBe(2);
    },
    processWatchdog(4),
  );
});

describe("changesets gate changeset files", () => {
  test(
    "a changed changesets README is not a changeset, and an untracked changeset file is",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      resetFixture(repo, baseSha);
      commitIn(repo, "edit gated path and the README", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
        ".changeset/README.md": "# Changed\n",
      });
      const readmeOnly = await checkTemplateGate(repo, "origin/main");
      expect(readmeOnly.code, output(readmeOnly)).toBe(3);
      writeFileTree(repo, { ".changeset/untracked.md": "---\n---\n\n" });
      const counted = await checkTemplateGate(repo, "origin/main");
      expect(counted.code, output(counted)).toBe(0);
      expect(JSON.parse(counted.stdout)).toMatchObject({
        result: { data: { changesets: [".changeset/untracked.md"] } },
      });
    },
    processWatchdog(2),
  );
});

describe("changesets gate unreadable and ignored changeset files", () => {
  test(
    "a file the changesets reader ignores is not a changeset, and malformed front matter is refused with its file named",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      resetFixture(repo, baseSha);
      commitIn(repo, "edit gated path", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
      });
      for (const name of ["AGENTS.md", "CLAUDE.md", "GEMINI.md"]) {
        commitIn(repo, `add ${name}`, { [`.changeset/${name}`]: "---\n---\n" });
        const ignored = await checkTemplateGate(repo, "origin/main");
        expect([name, ignored.code]).toEqual([name, 3]);
        expect(ignored.stderr).toContain("adds no changeset");
      }
      commitIn(repo, "add malformed changeset", {
        ".changeset/broken.md": "---\nthis: [is not\n---\n",
      });
      const malformed = await checkTemplateGate(repo, "origin/main");
      expect(malformed.code, output(malformed)).toBe(3);
      expect(JSON.parse(malformed.stdout)).toMatchObject({
        result: { causeCode: "DOMAIN_CHANGESET_UNREADABLE" },
      });
      expect(malformed.stderr).toContain(
        "The changeset .changeset/broken.md cannot be read as a changeset",
      );
      expect(malformed.stderr).toContain(
        "Repair: fix the front matter of .changeset/broken.md",
      );
    },
    processWatchdog(3),
  );

  test(
    "an unreadable changeset the branch did not add does not block it",
    async () => {
      const { repo } = createTemplateFixtureRepo();
      const { sha } = commitIn(repo, "old broken changeset on the base", {
        ".changeset/old-broken.md": "---\nthis: [is not\n---\n",
      });
      git(repo, "update-ref", "refs/remotes/origin/main", sha);
      commitIn(repo, "edit gated path and add a changeset", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
        ".changeset/good.md": "---\n---\n\n",
      });
      const good = await checkTemplateGate(repo, "origin/main");
      expect(good.code, output(good)).toBe(0);
    },
    processWatchdog(2),
  );
});

describe("changesets gate boundaries", () => {
  test(
    "a git location the caller exports does not point the gate at another repository",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      const { repo: other } = createTemplateFixtureRepo();
      resetFixture(repo, baseSha);
      commitIn(repo, "edit gated path", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
      });
      const hook = {
        GIT_DIR: join(other, ".git"),
        GIT_WORK_TREE: other,
        GIT_INDEX_FILE: join(other, ".git", "index"),
      };
      const refused = await runTemplateGate(
        repo,
        ["--base", "origin/main"],
        hook,
      );
      expect(refused.code, output(refused)).toBe(3);
      expect(refused.stderr).toContain('(first: "src/shared/recipe.ts")');
    },
    processWatchdog(2),
  );

  test(
    "every git call the gate makes runs with locks, lazy fetch, prompts and replaced objects off, whatever the caller exports",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      resetFixture(repo, baseSha);
      commitIn(repo, "edit gated path", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
      });
      const recorded = recordedGitEnvironment(folder("check-gated-git-env-"));
      await runTemplateGate(repo, ["--base", "origin/main"], {
        PATH: recorded.path,
        GIT_OPTIONAL_LOCKS: "1",
        GIT_NO_LAZY_FETCH: "0",
        GIT_TERMINAL_PROMPT: "1",
        GIT_NO_REPLACE_OBJECTS: "0",
      });
      const calls = recorded.calls();
      expect(calls.length).toBeGreaterThan(0);
      expect(
        calls.filter((call) => !call.startsWith(`${hardenedGitEnvironment} `)),
      ).toEqual([]);
    },
    processWatchdog(2),
  );

  test(
    "a path list git cut short at the output limit is refused, never passed",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      resetFixture(repo, baseSha);
      const longName = "x".repeat(200);
      const changes: Record<string, string> = {};
      for (let index = 0; index < 6_000; index += 1)
        changes[`docs/${String(index)}-${longName}.md`] = "x\n";
      writeFileTree(repo, changes);
      git(repo, "add", "--", "docs");
      git(repo, "commit", "--quiet", "-m", "many paths");
      const cut = await runTemplateGate(repo, ["--base", "origin/main"]);
      expect(cut.code, output(cut)).toBe(3);
      expect(cut.stderr).toContain("so its list may be cut short");
      expect(cut.stderr).toContain("Repair: pass a --base nearer");
    },
    processWatchdog(4),
  );

  test(
    "a missing git names its Repair",
    async () => {
      const { repo } = createTemplateFixtureRepo();
      const missing = await runTemplateGate(repo, ["--base", "origin/main"], {
        PATH: join(repo, "no-such-folder"),
      });
      expect(missing.code, output(missing)).toBe(3);
      expect(missing.stderr).toContain(
        "git is not on PATH. Repair: Install git so it is on PATH.",
      );
    },
    processWatchdog(2),
  );

  test(
    "a missing env names env in its Repair, not git",
    async () => {
      const { repo } = createTemplateFixtureRepo();
      const gitOnly = join(repo, "git-only");
      mkdirSync(gitOnly);
      symlinkSync(String(Bun.which("git")), join(gitOnly, "git"));
      const missing = await runTemplateGate(repo, ["--base", "origin/main"], {
        PATH: gitOnly,
      });
      expect(missing.code, output(missing)).toBe(3);
      expect(missing.stderr).toContain(
        "env is not on PATH. Repair: Install the system env program (part of coreutils) so it is on PATH.",
      );
      expect(missing.stderr).not.toContain("Install git");
    },
    processWatchdog(2),
  );
});

describe("generated-repository/scripts/check-gated-paths.ts", () => {
  test(
    "an untracked changeset is not counted, and the refusal's Repair names the git add that counts it",
    async () => {
      const { repo, baseSha } = createGeneratedFixtureRepo();
      resetFixture(repo, baseSha);
      commitIn(repo, "edit src", { "src/cli.ts": "export const cli = 2;\n" });
      writeFileTree(repo, { ".changeset/untracked.md": "---\n---\n\n" });
      const refused = await runGeneratedGate(repo);
      expect(refused).toEqual({
        exit: 1,
        stdout: "",
        stderr:
          'This branch changes 1 gated path(s) (first: "src/cli.ts") and its changeset .changeset/untracked.md is untracked, so git does not count it. Repair: run git add .changeset/untracked.md, then bun run check:changesets again.\n',
      });
      git(repo, "add", "--", ".changeset/untracked.md");
      expect((await runGeneratedGate(repo)).exit).toBe(0);
    },
    processWatchdog(2),
  );

  test(
    "refuses unnoted gated edits and admits added changesets or non-gated edits",
    async () => {
      const { repo, baseSha } = createGeneratedFixtureRepo();

      resetFixture(repo, baseSha);
      commitIn(repo, "edit src", { "src/cli.ts": "export const cli = 2;\n" });
      const unnoted = await runGeneratedGate(repo);
      expect(unnoted.exit).toBe(1);
      expect(unnoted.stderr).toContain('gated path(s) (first: "src/cli.ts")');

      commitIn(repo, "add empty changeset", {
        ".changeset/empty.md": "---\n---\n\n",
      });
      expect((await runGeneratedGate(repo)).exit).toBe(0);

      resetFixture(repo, baseSha);
      commitIn(repo, "readme only", { "README.md": "# Changed\n" });
      expect((await runGeneratedGate(repo)).exit).toBe(0);
    },
    processWatchdog(4),
  );

  test(
    "refuses rename-out, dot-files, non-ASCII paths, and index-only masked edits",
    async () => {
      const { repo, baseSha } = createGeneratedFixtureRepo();

      resetFixture(repo, baseSha);
      mkdirSync(join(repo, "moved"), { recursive: true });
      git(repo, "mv", "src/cli.ts", "moved/cli.ts");
      git(repo, "commit", "--quiet", "-m", "rename out");
      const renamed = await runGeneratedGate(repo);
      expect(renamed.exit).toBe(1);
      expect(renamed.stderr).toContain('gated path(s) (first: "src/cli.ts")');

      resetFixture(repo, baseSha);
      commitIn(repo, "dot-file", { "src/.e.ts": "export const e = 1;\n" });
      const dotFile = await runGeneratedGate(repo);
      expect(dotFile.exit).toBe(1);
      expect(dotFile.stderr).toContain('gated path(s) (first: "src/.e.ts")');

      resetFixture(repo, baseSha);
      commitIn(repo, "non-ascii", { "src/café.ts": "export const c = 1;\n" });
      const nonAscii = await runGeneratedGate(repo);
      expect(nonAscii.exit).toBe(1);
      expect(nonAscii.stderr).toContain('gated path(s) (first: "src/café.ts")');

      resetFixture(repo, baseSha);
      writeFileTree(repo, { "src/cli.ts": "export const cli = 2;\n" });
      git(repo, "add", "--", "src/cli.ts");
      writeFileTree(repo, { "src/cli.ts": "export const cli = 1;\n" });
      const stagedMasked = await runGeneratedGate(repo);
      expect(stagedMasked.exit).toBe(1);
      expect(stagedMasked.stderr).toContain(
        'gated path(s) (first: "src/cli.ts")',
      );
    },
    processWatchdog(4),
  );
});
