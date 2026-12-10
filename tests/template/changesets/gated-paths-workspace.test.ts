import { describe, expect, test } from "bun:test";
import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { gatedPackage, isGatedPath } from "../../../scripts/package-lister.ts";
import { ROOT } from "../../support/changesets-gate-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();

const workspacePackages = ["packages/demo", "tools/kit"] as const;
const workspaceFolders = [
  ...workspacePackages,
  "packages/demo-two",
  "examples/sample",
  "",
] as const;
const subfolders = ["src", "tests", "src-other", "", "src/nested"] as const;
const fileNames = ["index.ts", "package.json", ".dot.ts", "café.ts"] as const;

function pick<T>(items: readonly T[], seed: number): T {
  const item = items[seed % items.length];
  if (item === undefined) throw new Error("pick needs a non-empty list");
  return item;
}

function generatedPaths(): string[] {
  const paths: string[] = [];
  for (let seed = 0; seed < 400; seed += 1) {
    const parts = [
      pick(workspaceFolders, seed),
      pick(subfolders, Math.floor(seed / 5)),
      pick(fileNames, Math.floor(seed / 25)),
    ].filter((part) => part !== "");
    paths.push(parts.join("/"));
  }
  return [...new Set(paths)];
}

const handWrittenGatedOwners: ReadonlyMap<RegExp, string> = new Map([
  [/^packages\/demo\/(?:package\.json|src\/.+)$/u, "packages/demo"],
  [/^tools\/kit\/(?:package\.json|src\/.+)$/u, "tools/kit"],
]);

function oracleOwner(path: string): string | undefined {
  for (const [pattern, owner] of handWrittenGatedOwners)
    if (pattern.test(path)) return owner;
  return undefined;
}

describe("gated paths in a Workspace repository", () => {
  test("every generated path is gated exactly when it is a Workspace package's src/ file, a Workspace package's package.json or the root package.json", () => {
    const paths = generatedPaths();
    expect(paths.length).toBeGreaterThan(60);
    expect(paths).toContain("packages/demo/src/index.ts");
    expect(paths).toContain("packages/demo-two/src/index.ts");
    for (const path of paths) {
      const owner = oracleOwner(path);
      expect([path, gatedPackage(path, workspacePackages)]).toEqual([
        path,
        owner,
      ]);
      expect([path, isGatedPath(path, workspacePackages)]).toEqual([
        path,
        owner !== undefined || path === "package.json",
      ]);
    }
  });

  test("a one-package repository keeps its root src/ and package.json as its gated paths", () => {
    const cases: readonly (readonly [string, boolean])[] = [
      ["package.json", true],
      ["src/cli.ts", true],
      ["src/nested/file.ts", true],
      ["src/.e.ts", true],
      ["tests/cli.test.ts", false],
      ["src-other/file.ts", false],
      ["nested/package.json", false],
      ["README.md", false],
    ];
    for (const [path, gated] of cases) {
      expect([path, isGatedPath(path, ["."])]).toEqual([path, gated]);
      expect([path, gatedPackage(path, ["."])]).toEqual([
        path,
        gated ? "." : undefined,
      ]);
    }
  });
});

function createWorkspaceFixtureRepo(): {
  readonly repo: string;
  readonly baseSha: string;
} {
  const repo = folder("check-gated-workspace-");
  initRepository(repo);
  symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
  const { sha: baseSha } = commitIn(repo, "base", {
    ".changeset/config.json": readFileSync(
      join(ROOT, "generated-repository/changeset/config.json"),
      "utf8",
    ),
    ".changeset/README.md": "# Changesets\n",
    "scripts/check-gated-paths.ts": readFileSync(
      join(ROOT, "generated-repository/scripts/check-gated-paths.ts"),
      "utf8",
    ),
    "scripts/package-lister.ts": readFileSync(
      join(ROOT, "scripts/package-lister.ts"),
      "utf8",
    ),
    "package.json": JSON.stringify({
      name: "demo-workspace",
      private: true,
      workspaces: ["packages/*", "tools/*"],
    }),
    "README.md": "# Demo\n",
    "packages/demo/package.json": JSON.stringify({
      name: "demo",
      version: "0.0.0",
    }),
    "packages/demo/src/index.ts": "export const demo = 1;\n",
    "packages/demo/tests/index.test.ts": "export const ok = true;\n",
    "tools/kit/package.json": JSON.stringify({ name: "kit", version: "0.0.0" }),
    "tools/kit/src/index.ts": "export const kit = 1;\n",
    "examples/sample/package.json": JSON.stringify({ name: "sample" }),
    "examples/sample/src/index.ts": "export const sample = 1;\n",
  });
  git(repo, "update-ref", "refs/remotes/origin/main", baseSha);
  return { repo, baseSha };
}

function resetFixture(repo: string, sha: string): void {
  git(repo, "checkout", "--force", "--quiet", "--detach", sha);
  git(repo, "clean", "-fdq", "-e", "node_modules");
}

function runGeneratedGate(repo: string) {
  return spawnBounded([process.execPath, "scripts/check-gated-paths.ts"], {
    cwd: repo,
    env: { ...inherited(), ...gitEnv, NO_COLOR: "1", FORCE_COLOR: "0" },
    processGroup: true,
  });
}

describe("generated-repository/scripts/check-gated-paths.ts on a Workspace repository", () => {
  test(
    "a Workspace package's src/ change with no changeset fails, and its tests/ change passes",
    async () => {
      const { repo, baseSha } = createWorkspaceFixtureRepo();

      resetFixture(repo, baseSha);
      commitIn(repo, "edit package src", {
        "packages/demo/src/index.ts": "export const demo = 2;\n",
      });
      const unnoted = await runGeneratedGate(repo);
      expect(unnoted.exit).toBe(1);
      expect(unnoted.stderr).toContain(
        'This branch changes 1 gated path(s) (first: "packages/demo/src/index.ts") and adds no changeset. Repair:',
      );
      commitIn(repo, "add changeset", {
        ".changeset/demo.md": '---\n"demo": patch\n---\n\nDemo.\n',
      });
      expect((await runGeneratedGate(repo)).exit).toBe(0);

      resetFixture(repo, baseSha);
      commitIn(repo, "edit package tests", {
        "packages/demo/tests/index.test.ts": "export const ok = false;\n",
      });
      const testsOnly = await runGeneratedGate(repo);
      expect(testsOnly.stderr).toBe("");
      expect(testsOnly.exit).toBe(0);
    },
    processWatchdog(4),
  );

  test(
    "a package under a second glob, a Workspace package's package.json, a removed package and the root package.json are gated; an unlisted folder is not",
    async () => {
      const { repo, baseSha } = createWorkspaceFixtureRepo();
      const cases: readonly (readonly [
        string,
        Record<string, string | null>,
        string | undefined,
      ])[] = [
        [
          "second glob",
          { "tools/kit/src/index.ts": "export const kit = 2;\n" },
          "tools/kit/src/index.ts",
        ],
        [
          "package manifest",
          {
            "packages/demo/package.json": JSON.stringify({
              name: "demo",
              version: "0.0.1",
            }),
          },
          "packages/demo/package.json",
        ],
        [
          "removed package",
          {
            "tools/kit/package.json": null,
            "tools/kit/src/index.ts": null,
          },
          "tools/kit/package.json",
        ],
        [
          "root manifest",
          {
            "package.json": JSON.stringify({
              name: "demo-workspace",
              private: true,
              workspaces: ["packages/*", "tools/*"],
              scripts: {},
            }),
          },
          "package.json",
        ],
        [
          "unlisted folder",
          { "examples/sample/src/index.ts": "export const sample = 2;\n" },
          undefined,
        ],
      ];
      for (const [label, changes, firstGated] of cases) {
        resetFixture(repo, baseSha);
        commitIn(repo, label, changes);
        const run = await runGeneratedGate(repo);
        expect([label, run.exit]).toEqual([
          label,
          firstGated === undefined ? 0 : 1,
        ]);
        if (firstGated !== undefined)
          expect(run.stderr).toContain(`(first: "${firstGated}")`);
      }
    },
    processWatchdog(6),
  );
});
