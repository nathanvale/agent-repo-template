import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const ROOT = resolve(import.meta.dir, "../../..");
const changesetBinary = join(ROOT, "node_modules/.bin/changeset");
const folder = ownedFolders();

const earlierChangesSection = [
  "## Earlier changes",
  "",
  "- feat: initial bootstrap ([#1](https://example.test/pull/1))",
  "- fix: keep trailing history intact ([#2](https://example.test/pull/2))",
  "",
].join("\n");

const initialChangelog = `# demo-app\n\n${earlierChangesSection}`;

function createGeneratedChangesetFixture(
  extraFiles: Record<string, string> = {},
): string {
  const repo = folder("changeset-version-");
  initRepository(repo);
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
  commitIn(repo, "base", {
    ".gitignore": "node_modules\n",
    ".changeset/config.json": readFileSync(
      join(ROOT, "generated-repository/changeset/config.json"),
      "utf8",
    ),
    ".changeset/README.md": readFileSync(
      join(ROOT, "generated-repository/changeset/README.md"),
      "utf8",
    ),
    "package.json": `${JSON.stringify({ name: "demo-app", version: "0.1.0", private: true }, null, 2)}\n`,
    "CHANGELOG.md": initialChangelog,
    ...extraFiles,
  });
  return repo;
}

function runChangesetVersion(repo: string) {
  return runChangeset(repo, ["version"]);
}

function runChangeset(repo: string, args: readonly string[]) {
  return spawnBounded([process.execPath, changesetBinary, ...args], {
    cwd: repo,
    env: { ...inherited(), ...gitEnv, NO_COLOR: "1", FORCE_COLOR: "0" },
    processGroup: true,
  });
}

describe("generated-repository/changeset/config.json with changeset version", () => {
  test(
    "bumps package.json, writes the minor version above an unchanged Earlier changes section, and deletes the consumed changeset",
    async () => {
      const changesetPath = ".changeset/2026-11-25-add-widget.md";
      const repo = createGeneratedChangesetFixture({
        [changesetPath]:
          '---\n"demo-app": minor\n---\n\nAdded widget command.\n',
      });

      const run = await runChangesetVersion(repo);

      expect(run.exit).toBe(0);
      const packageRecord = JSON.parse(
        readFileSync(join(repo, "package.json"), "utf8"),
      ) as { version?: string };
      expect(packageRecord.version).toBe("0.2.0");
      expect(existsSync(join(repo, changesetPath))).toBe(false);

      const changelog = readFileSync(join(repo, "CHANGELOG.md"), "utf8");
      const versionHeadingIndex = changelog.indexOf("## 0.2.0");
      const earlierHeadingIndex = changelog.indexOf("## Earlier changes");
      expect(versionHeadingIndex).toBeGreaterThan(-1);
      expect(earlierHeadingIndex).toBeGreaterThan(versionHeadingIndex);
      expect(changelog).toContain("Added widget command.");
      expect(changelog.slice(earlierHeadingIndex)).toBe(earlierChangesSection);
    },
    processWatchdog(1),
  );

  test(
    "exits 1 and changes no file when no changeset is pending",
    async () => {
      const repo = createGeneratedChangesetFixture();

      const run = await runChangesetVersion(repo);

      expect(run.exit).toBe(1);
      expect(run.stdout).toContain("No unreleased changesets found.");
      expect(git(repo, "status", "--porcelain")).toBe("");
    },
    processWatchdog(1),
  );

  test(
    "exits 0 and deletes only the empty changeset when only an empty changeset is pending",
    async () => {
      const changesetPath = ".changeset/2026-11-26-empty.md";
      const repo = createGeneratedChangesetFixture({
        [changesetPath]: "---\n---\n\n",
      });

      const run = await runChangesetVersion(repo);

      expect(run.exit).toBe(0);
      expect(git(repo, "status", "--porcelain")).toBe(`D ${changesetPath}`);
      expect(existsSync(join(repo, changesetPath))).toBe(false);
      const packageRecord = JSON.parse(
        readFileSync(join(repo, "package.json"), "utf8"),
      ) as { version?: string };
      expect(packageRecord.version).toBe("0.1.0");
      expect(readFileSync(join(repo, "CHANGELOG.md"), "utf8")).toBe(
        initialChangelog,
      );
    },
    processWatchdog(1),
  );

  test(
    "exits 1 and changes no file when .changeset/config.json is broken",
    async () => {
      const repo = createGeneratedChangesetFixture({
        ".changeset/config.json": "{ not valid json\n",
      });

      const run = await runChangesetVersion(repo);

      expect(run.exit).toBe(1);
      expect(run.stdout).toContain("SyntaxError");
      expect(git(repo, "status", "--porcelain")).toBe("");
    },
    processWatchdog(1),
  );

  test(
    "exits 1 and changes no file when a pending changeset names a missing package",
    async () => {
      const repo = createGeneratedChangesetFixture({
        ".changeset/2026-11-26-missing.md":
          '---\n"missing-package": minor\n---\n\nChanged missing package.\n',
      });

      const run = await runChangesetVersion(repo);

      expect(run.exit).toBe(1);
      expect(run.stdout).toContain("missing-package");
      expect(run.stdout).toContain("not in the workspace");
      expect(git(repo, "status", "--porcelain")).toBe("");
    },
    processWatchdog(1),
  );

  test(
    "the documented release steps leave changeset status green on the version branch only once an empty changeset is added",
    async () => {
      const repo = createGeneratedChangesetFixture({
        ".changeset/2026-11-25-add-widget.md":
          '---\n"demo-app": minor\n---\n\nAdded widget command.\n',
      });
      git(repo, "switch", "--quiet", "-c", "release");
      expect((await runChangesetVersion(repo)).exit).toBe(0);
      git(
        repo,
        "add",
        "--all",
        "--",
        "package.json",
        "CHANGELOG.md",
        ".changeset",
      );
      git(repo, "commit", "--quiet", "-m", "version");

      expect(
        (await runChangeset(repo, ["status", "--since", "main"])).exit,
      ).toBe(1);

      expect((await runChangeset(repo, ["add", "--empty"])).exit).toBe(0);
      git(repo, "add", "--", ".changeset");
      git(repo, "commit", "--quiet", "-m", "empty changeset");

      expect(
        (await runChangeset(repo, ["status", "--since", "main"])).exit,
      ).toBe(0);
    },
    processWatchdog(1),
  );
});

function releaseSectionOf(relativePath: string): string {
  const content = readFileSync(join(ROOT, relativePath), "utf8");
  const start = content.indexOf("## Release");
  expect(start).toBeGreaterThan(-1);
  return content.slice(start);
}

function backfillStepOf(relativePath: string): string {
  const section = releaseSectionOf(relativePath);
  const match = /^One-time backfill.+$/m.exec(section);
  expect(match?.[0]).toBeDefined();
  return match?.[0] ?? "";
}

function agentGatesCommandSpansOf(relativePath: string): string[] {
  const content = readFileSync(join(ROOT, relativePath), "utf8");
  return [...content.matchAll(/`([^`\n]+)`/g)]
    .map((match) => match[1] ?? "")
    .filter((span) => /agent-gates\S* [a-z]/.test(span));
}

function releaseStepOneOf(relativePath: string): string {
  const section = releaseSectionOf(relativePath);
  const match = /^1\. (.+)$/m.exec(section);
  expect(match?.[1]).toBeDefined();
  return match?.[1] ?? "";
}

describe("release step documentation", () => {
  const releaseDocs = [
    "generated-repository/changeset/README.md",
    "docs/agents/pull-requests.md",
  ] as const;

  test("Release step 1 decides nothing to release from pending changesets before running changeset version and reports any non-zero exit as a failure", () => {
    for (const docPath of releaseDocs) {
      const stepOne = releaseStepOneOf(docPath);
      expect(stepOne).not.toContain("git status --porcelain");
      expect(stepOne).not.toMatch(/Exit 1.*means nothing to release/i);
      const checkIndex = stepOne.indexOf(".changeset/*.md");
      const versionIndex = stepOne.indexOf("bun run --bun changeset version");
      expect(checkIndex).toBeGreaterThan(-1);
      expect(versionIndex).toBeGreaterThan(checkIndex);
      expect(stepOne).toContain("README.md");
      expect(stepOne).toMatch(/any non-zero exit is a failure/i);
      expect(stepOne).toContain('never "nothing to release"');
    }
  });

  test("Release step 1 treats empty-only pending changesets as nothing to release so no empty version pull request is cut", () => {
    for (const docPath of releaseDocs) {
      const stepOne = releaseStepOneOf(docPath);
      expect(stepOne).toMatch(/every pending changeset is empty/i);
      expect(stepOne).toContain("no package in its front matter");
      expect(stepOne).toContain("empty version pull request");
    }
  });

  test("Release backfill instructions name agent-gates changelog backfill in both the template README and pull-requests guide", () => {
    for (const docPath of releaseDocs) {
      const section = releaseSectionOf(docPath);
      expect(section).toContain(
        "agent-gates/src/cli.ts changelog backfill --pull-requests",
      );
      expect(section).not.toContain("agent-gates changelog earlier");
    }
  });

  test("Release backfill applies only to a repository that adopted Changesets after its first pull requests and has no Earlier changes heading yet", () => {
    for (const docPath of releaseDocs) {
      const step = backfillStepOf(docPath);
      expect(step).toContain(
        "only for a repository that adopted Changesets after its first pull requests",
      );
      expect(step).toContain(
        "whose `CHANGELOG.md` has no `## Earlier changes` heading",
      );
      expect(step).toContain("`github:nathanvale/agent-gates`");
    }
  });

  test("every agent-gates command the release docs name runs through bun from node_modules, since the package bin has no shebang", () => {
    for (const docPath of releaseDocs) {
      const spans = agentGatesCommandSpansOf(docPath);
      expect(spans.length).toBeGreaterThan(0);
      const unrunnable = spans.filter(
        (span) => !span.startsWith("bun node_modules/agent-gates/src/cli.ts "),
      );
      expect(unrunnable.map((span) => `${docPath}: ${span}`)).toEqual([]);
    }
  });

  test(
    "the documented backfill command runs and writes one Earlier changes heading",
    async () => {
      for (const docPath of releaseDocs) {
        const repo = folder("changeset-backfill-");
        symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
        writeFileSync(
          join(repo, "pull-requests.json"),
          JSON.stringify([
            {
              number: 1,
              title: "feat: initial bootstrap",
              mergedAt: "2026-01-01T00:00:00Z",
              url: "https://example.test/pull/1",
            },
            {
              number: 2,
              title: "chore: adopt Changesets",
              mergedAt: "2026-01-02T00:00:00Z",
              url: "https://example.test/pull/2",
            },
          ]),
        );
        const [span] = agentGatesCommandSpansOf(docPath).filter((command) =>
          command.includes(" changelog backfill "),
        );
        const argv = (span ?? "")
          .replace("<file>", "pull-requests.json")
          .replace("<n>", "2")
          .replace("__PACKAGE_NAME__", "demo-app")
          .split(" ");
        expect(argv[0]).toBe("bun");

        const run = await spawnBounded([process.execPath, ...argv.slice(1)], {
          cwd: repo,
          env: { ...inherited(), NO_COLOR: "1", FORCE_COLOR: "0" },
          processGroup: true,
        });

        expect({ docPath, exit: run.exit, stderr: run.stderr }).toEqual({
          docPath,
          exit: 0,
          stderr: "",
        });
        const record = JSON.parse(run.stdout) as {
          result?: { data?: { changelog?: string } };
        };
        const changelog = record.result?.data?.changelog ?? "";
        expect(changelog.split("## Earlier changes").length).toBe(2);
        expect(changelog).toContain(
          "- feat: initial bootstrap ([#1](https://example.test/pull/1))",
        );
      }
    },
    processWatchdog(2),
  );
});
