import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import {
  invoke,
  requireSuccess,
  runIn,
  stageGeneratedRepository,
} from "../../support/bootstrap-cli-fixture.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { generatedCheckBound, processWatchdog } from "../../support/process.ts";
import {
  readTurboInputs,
  rootReadProblems,
} from "../../support/repository-checks-root-reads.ts";
import { testFolder } from "../../support/test-folder.ts";
import { dryRun, turbo } from "../../support/turbo-fixture.ts";

const REPOSITORY_CHECKS_TEST = "@repo/repository-checks#test";
const FRONT_DOOR = "packages/demo";

type BranchChange =
  | { readonly kind: "none" }
  | { readonly kind: "append"; readonly path: string; readonly suffix: string }
  | { readonly kind: "write"; readonly path: string; readonly content: string };

type AffectedRow = {
  readonly label: string;
  readonly change: BranchChange;
  readonly selectsRepositoryChecks: boolean;
  readonly expectNoTasks?: true;
};

const affectedRows: readonly AffectedRow[] = [
  {
    label: "no change on the branch",
    change: { kind: "none" },
    selectsRepositoryChecks: false,
    expectNoTasks: true,
  },
  {
    label: "README.md only",
    change: { kind: "append", path: "README.md", suffix: "\n" },
    selectsRepositoryChecks: false,
  },
  {
    label: "scripts/check-names.ts",
    change: {
      kind: "append",
      path: "scripts/check-names.ts",
      suffix: "\n",
    },
    selectsRepositoryChecks: true,
  },
  {
    label: "scripts/commit-labels/labels.ts",
    change: {
      kind: "append",
      path: "scripts/commit-labels/labels.ts",
      suffix: "\n",
    },
    selectsRepositoryChecks: true,
  },
  {
    label: "root package.json",
    change: { kind: "append", path: "package.json", suffix: "\n" },
    selectsRepositoryChecks: true,
  },
  {
    label: ".agents/skills/agent-cli-kernel/SKILL.md",
    change: {
      kind: "append",
      path: ".agents/skills/agent-cli-kernel/SKILL.md",
      suffix: "\n",
    },
    selectsRepositoryChecks: true,
  },
  {
    label: ".changeset/probe.md",
    change: {
      kind: "write",
      path: ".changeset/probe.md",
      content: '---\n"workspace-inputs": patch\n---\n\nProbe.\n',
    },
    selectsRepositoryChecks: true,
  },
  {
    label: "packages/test-support/src/index.ts",
    change: {
      kind: "append",
      path: "packages/test-support/src/index.ts",
      suffix: "\n",
    },
    selectsRepositoryChecks: true,
  },
];

function collectTypeScriptFiles(folder: string): ReadonlyMap<string, string> {
  const entries = readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .filter((path) => !path.startsWith("node_modules/"))
    .toSorted();
  return new Map(
    entries.map((path) => [path, readFileSync(join(folder, path), "utf8")]),
  );
}

function syntheticSource(body: string): ReadonlyMap<string, string> {
  return new Map([["synthetic.test.ts", body]]);
}

function generatedPaths(
  prefixes: readonly string[],
  count: number,
): readonly string[] {
  let state = 270;
  const next = (bound: number): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor(state / 65_536) % bound;
  };
  return Array.from({ length: count }, (_, index) => {
    const prefix = prefixes[index % prefixes.length] ?? "scripts";
    const depth = 1 + next(3);
    const tail = Array.from({ length: depth }, (__, step) => `part${step}`);
    return `${prefix}/${tail.join("/")}/file-${index}.ts`;
  });
}

describe("Workspace packages/repository-checks test task inputs", () => {
  let suiteFolder = "";
  let workspaceRoot = "";
  let baseCommit = "";

  beforeAll(async () => {
    suiteFolder = testFolder("repository-checks-inputs-");
    workspaceRoot = join(suiteFolder, "workspace-inputs");
    requireSuccess(
      await invoke(
        "--destination",
        workspaceRoot,
        "--source-packet",
        "https://example.test/spec",
        "--front-door-package",
        FRONT_DOOR,
        "--json",
      ),
      "bootstrap workspace-inputs",
    );
    stageGeneratedRepository(workspaceRoot);
    git(workspaceRoot, "commit", "--quiet", "--no-verify", "-m", "chore: base");
    baseCommit = git(workspaceRoot, "rev-parse", "HEAD");
    git(workspaceRoot, "update-ref", "refs/remotes/origin/main", baseCommit);
  }, processWatchdog(3));

  afterAll(() => {
    if (suiteFolder !== "") {
      rmSync(suiteFolder, { recursive: true, force: true });
    }
  });

  test.each(affectedRows.map((row) => [row.label, row] as const))(
    "affected dry run for %s selects @repo/repository-checks#test only when it reads that file",
    (_label, row) => {
      git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
      if (row.change.kind === "append") {
        const content = `${readFileSync(join(workspaceRoot, row.change.path), "utf8")}${row.change.suffix}`;
        commitIn(workspaceRoot, `chore: touch ${row.change.path}`, {
          [row.change.path]: content,
        });
      } else if (row.change.kind === "write") {
        commitIn(workspaceRoot, `chore: write ${row.change.path}`, {
          [row.change.path]: row.change.content,
        });
      }
      const tasks = dryRun(workspaceRoot, ["build", "test", "--affected"], {
        TURBO_SCM_BASE: "origin/main",
      });
      if (row.expectNoTasks === true) {
        expect([...tasks.keys()]).toEqual([]);
      } else {
        expect(tasks.has(REPOSITORY_CHECKS_TEST)).toBe(
          row.selectsRepositoryChecks,
        );
      }
    },
    processWatchdog(2),
  );

  test(
    "breaking scripts/check-gated-paths.ts busts a warmed cache and fails the real --affected run without --force",
    async () => {
      git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
      requireSuccess(
        await runIn(workspaceRoot, ["install", "--frozen-lockfile"], {}),
        "bun install --frozen-lockfile in workspace-inputs",
      );
      const warm = turbo(
        workspaceRoot,
        ["run", "test", "--filter=@repo/repository-checks"],
        { TURBO_SCM_BASE: "origin/main" },
      );
      expect(warm.exitCode, `${warm.stderr}${warm.stdout}`).toBe(0);

      const target = join(workspaceRoot, "scripts/check-gated-paths.ts");
      const original = readFileSync(target, "utf8");
      const broken = original.replace("adds no changeset", "adds no note");
      expect(broken).not.toBe(original);
      commitIn(workspaceRoot, "fix: break check-gated-paths refusal text", {
        "scripts/check-gated-paths.ts": broken,
      });
      const outcome = turbo(
        workspaceRoot,
        ["run", "build", "test", "--affected", "--output-logs=errors-only"],
        { TURBO_SCM_BASE: "origin/main" },
      );
      git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
      expect(
        {
          exitCode: outcome.exitCode,
          ranRepositoryChecks: `${outcome.stdout}${outcome.stderr}`.includes(
            "@repo/repository-checks:test",
          ),
        },
        `${outcome.stderr}${outcome.stdout}`,
      ).toEqual({
        exitCode: 1,
        ranRepositoryChecks: true,
      });
    },
    generatedCheckBound,
  );

  test("every root path read anywhere under packages/repository-checks is covered by tasks.test.inputs or globalDependencies", () => {
    git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
    const packageFiles = collectTypeScriptFiles(
      join(workspaceRoot, "packages/repository-checks"),
    );
    expect([...packageFiles.keys()]).toEqual([
      "src/build-bundles.ts",
      "src/kernel-pin.ts",
      "src/refusal-entry.ts",
      "tests/changeset-action.test.ts",
      "tests/entry-files.test.ts",
      "tests/git-fixture.test.ts",
      "tests/pointer-skills.test.ts",
      "tests/support/git-fixture.ts",
    ]);
    const config = readTurboInputs(
      join(workspaceRoot, "turbo.json"),
      join(workspaceRoot, "packages/repository-checks/turbo.json"),
    );
    expect(rootReadProblems(packageFiles, config)).toEqual([]);
  });

  test("the root-read class check admits generated paths under declared inputs and refuses generated unlisted paths", () => {
    git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
    const config = readTurboInputs(
      join(workspaceRoot, "turbo.json"),
      join(workspaceRoot, "packages/repository-checks/turbo.json"),
    );
    const admitted = [
      ...generatedPaths(["scripts", ".agents/skills", ".changeset"], 18),
      "package.json",
      "bun.lock",
      "node_modules/agent-cli-kernel/.bun-tag",
    ];
    for (const path of admitted) {
      const source = syntheticSource(
        `import { join } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst p = join(repositoryRoot(), ${JSON.stringify(path)});\n`,
      );
      expect(rootReadProblems(source, config), path).toEqual([]);
    }
    const unlisted = [
      ...generatedPaths(["docs", "config", ".github/workflows"], 12),
      "README.md",
      "GLOSSARY.md",
    ];
    for (const path of unlisted) {
      const source = syntheticSource(
        `import { join } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst p = join(repositoryRoot(), ${JSON.stringify(path)});\n`,
      );
      expect(rootReadProblems(source, config), path).toEqual([
        `synthetic.test.ts reads root path "${path}", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.`,
      ]);
    }
  });

  test.each([
    [
      "resolve with unlisted path",
      'import { resolve } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst p = resolve(repositoryRoot(), "docs", "guide.md");\n',
      [
        'synthetic.test.ts reads root path "docs/guide.md", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.',
      ],
    ],
    [
      "member path.join with template expression",
      'import path from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst dir = "config";\nconst p = path.join(repositoryRoot(), `${dir}/rules.mjs`);\n',
      [
        'synthetic.test.ts reads root path "config/rules.mjs", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.',
      ],
    ],
    [
      "parent segment escaping scripts/ into README.md",
      'import { join } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst p = join(repositoryRoot(), "scripts", "..", "README.md");\n',
      [
        'synthetic.test.ts reads root path "README.md", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.',
      ],
    ],
    [
      "chained join from root binding",
      'import { join } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst root = repositoryRoot();\nconst dir = join(root, "config");\nconst file = join(dir, "rules.mjs");\n',
      [
        'synthetic.test.ts reads root path "config", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.',
        'synthetic.test.ts reads root path "config/rules.mjs", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.',
      ],
    ],
    [
      "unrecognized repositoryRoot() consumer",
      'import { repositoryRoot } from "@repo/test-support";\nconst root = repositoryRoot();\ninspectRoot(root);\n',
      [
        "synthetic.test.ts passes repositoryRoot() to unrecognized expression inspectRoot(root), so its root input cannot be verified.",
      ],
    ],
  ])("refuses must-refuse syntax form: %s", (_label, body, expected) => {
    git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
    const config = readTurboInputs(
      join(workspaceRoot, "turbo.json"),
      join(workspaceRoot, "packages/repository-checks/turbo.json"),
    );
    expect(rootReadProblems(syntheticSource(body), config)).toEqual(expected);
  });

  test("refuses turbo.json missing $TURBO_EXTENDS$ or $TURBO_DEFAULT$", () => {
    const empty = new Map<string, string>();
    expect(
      rootReadProblems(empty, {
        rootTestInputs: ["$TURBO_DEFAULT$"],
        packageTestInputs: ["$TURBO_DEFAULT$"],
        globalDependencies: [],
      }),
    ).toEqual([
      "packages/repository-checks/turbo.json tasks.test.inputs must start with $TURBO_EXTENDS$ so it inherits $TURBO_DEFAULT$ from root turbo.json.",
    ]);
    expect(
      rootReadProblems(empty, {
        rootTestInputs: [],
        packageTestInputs: ["$TURBO_EXTENDS$"],
        globalDependencies: [],
      }),
    ).toEqual([
      "root turbo.json tasks.test.inputs must include $TURBO_DEFAULT$.",
    ]);
  });
});
