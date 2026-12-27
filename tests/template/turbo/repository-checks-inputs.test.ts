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
import {
  dryRun,
  summarizedOutcome,
  turbo,
} from "../../support/turbo-fixture.ts";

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

function syntheticSource(
  body: string,
  file = "tests/synthetic.test.ts",
): ReadonlyMap<string, string> {
  return new Map([[file, body]]);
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
      const { outcome, tasks } = summarizedOutcome(
        workspaceRoot,
        ["build", "test", "--affected"],
        { TURBO_SCM_BASE: "origin/main" },
      );
      git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
      const repoChecks = tasks.get(REPOSITORY_CHECKS_TEST);
      const failedTasks = [...tasks.values()]
        .filter((task) => task.exitCode !== undefined && task.exitCode !== 0)
        .map((task) => task.taskId);
      expect(
        {
          exitCode: outcome.exitCode,
          cacheStatus: repoChecks?.cacheStatus,
          taskExitCode: repoChecks?.exitCode,
          failedTasks,
        },
        `${outcome.stderr}${outcome.stdout}`,
      ).toEqual({
        exitCode: 1,
        cacheStatus: "MISS",
        taskExitCode: 1,
        failedTasks: [REPOSITORY_CHECKS_TEST],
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
        `tests/synthetic.test.ts:3 reads root path "${path}", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.`,
      ]);
    }
  });

  test.each([
    [
      "resolve with unlisted path",
      'import { resolve } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst p = resolve(repositoryRoot(), "docs", "guide.md");\n',
      'tests/synthetic.test.ts:3 reads root path "docs/guide.md"',
    ],
    [
      "member path.join with template expression",
      'import path from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst dir = "config";\nconst p = path.join(repositoryRoot(), `${dir}/rules.mjs`);\n',
      'tests/synthetic.test.ts:4 reads root path "config/rules.mjs"',
    ],
    [
      "parent segment escaping scripts/ into README.md",
      'import { join } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst p = join(repositoryRoot(), "scripts", "..", "README.md");\n',
      'tests/synthetic.test.ts:3 reads root path "README.md"',
    ],
    [
      "chained join from root binding",
      'import { join } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst root = repositoryRoot();\nconst dir = join(root, "config");\nconst file = join(dir, "rules.mjs");\n',
      'tests/synthetic.test.ts:4 reads root path "config"',
    ],
    [
      "unrecognized repositoryRoot() consumer",
      'import { repositoryRoot } from "@repo/test-support";\nconst root = repositoryRoot();\ninspectRoot(root);\n',
      "tests/synthetic.test.ts:3 ",
    ],
    [
      "template string with root binding in readFileSync",
      'import { readFileSync } from "node:fs";\nimport { repositoryRoot } from "@repo/test-support";\nconst root = repositoryRoot();\nreadFileSync(`${root}/README.md`, "utf8");\n',
      "tests/synthetic.test.ts:4 ",
    ],
    [
      "template string with root binding inside Bun.file",
      'import { repositoryRoot } from "@repo/test-support";\nconst root = repositoryRoot();\nBun.file(`${root}/docs/guide.md`);\n',
      "tests/synthetic.test.ts:3 ",
    ],
    [
      "root binding in Bun.spawnSync cwd option",
      'import { repositoryRoot } from "@repo/test-support";\nconst root = repositoryRoot();\nBun.spawnSync(["git", "status"], { cwd: root });\n',
      "tests/synthetic.test.ts:3 ",
    ],
    [
      "aliased root binding",
      'import { join } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst root = repositoryRoot();\nconst r = root;\njoin(r, "README.md");\n',
      'tests/synthetic.test.ts:5 reads root path "README.md"',
    ],
    [
      "aliased repositoryRoot import",
      'import { join } from "node:path";\nimport { repositoryRoot as repoRoot } from "@repo/test-support";\nconst root = repoRoot();\njoin(root, "README.md");\n',
      'tests/synthetic.test.ts:4 reads root path "README.md"',
    ],
    [
      "new URL leaving the package via import.meta.url",
      'const target = new URL("../../../README.md", import.meta.url);\nvoid target;\n',
      'tests/synthetic.test.ts:1 reads root path "README.md"',
    ],
    [
      "join leaving the package via import.meta.dir",
      'import { join } from "node:path";\nconst target = join(import.meta.dir, "../../../README.md");\nvoid target;\n',
      'tests/synthetic.test.ts:2 reads root path "README.md"',
    ],
    [
      "relative import leaving the package",
      'import { x } from "../../../config/rules.ts";\nvoid x;\n',
      'tests/synthetic.test.ts:1 reads root path "config/rules.ts"',
    ],
    [
      "helper calling readChangesets and also reading another root file",
      'import { readFileSync } from "node:fs";\nimport { join } from "node:path";\nimport { readChangesets } from "@changesets/read";\nimport { repositoryRoot } from "@repo/test-support";\nasync function inspectChangesets(dir: string) {\n  await readChangesets(dir);\n  readFileSync(join(dir, "GLOSSARY.md"), "utf8");\n}\nconst root = repositoryRoot();\nawait inspectChangesets(root);\n',
      "tests/synthetic.test.ts:10 ",
    ],
    [
      "createRequire with relative require leaving the package",
      'import { createRequire } from "node:module";\nconst req = createRequire(import.meta.url);\nreq("../../../config/rules.ts");\n',
      'tests/synthetic.test.ts:3 reads root path "config/rules.ts"',
    ],
    [
      "multi-parameter helper delegating one param to readChangesets and reading another",
      'import { readFileSync } from "node:fs";\nimport { join } from "node:path";\nimport { readChangesets } from "@changesets/read";\nimport { repositoryRoot } from "@repo/test-support";\nasync function inspectBoth(a: string, b: string) {\n  await readChangesets(a);\n  readFileSync(join(b, "README.md"), "utf8");\n}\nconst root = repositoryRoot();\nawait inspectBoth("/tmp/other", root);\n',
      "tests/synthetic.test.ts:10 ",
    ],
    [
      "namespace import of repositoryRoot",
      'import { join } from "node:path";\nimport * as support from "@repo/test-support";\nconst root = support.repositoryRoot();\njoin(root, "README.md");\n',
      'tests/synthetic.test.ts:4 reads root path "README.md"',
    ],
    [
      "zero root reads found",
      "export const value = 1;\n",
      "no root reads were found",
    ],
  ])("refuses must-refuse syntax form: %s", (_label, body, expectedPrefix) => {
    git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
    const config = readTurboInputs(
      join(workspaceRoot, "turbo.json"),
      join(workspaceRoot, "packages/repository-checks/turbo.json"),
    );
    const problems = rootReadProblems(syntheticSource(body), config);
    expect(problems.length, JSON.stringify(problems)).toBeGreaterThan(0);
    expect(problems[0]).toContain(expectedPrefix);
  });

  test.each([
    [
      "relative import into declared scripts input",
      'import { x } from "../../../scripts/check-names.ts";\nvoid x;\n',
    ],
    [
      "join from import.meta.dir into declared scripts input",
      'import { readFileSync } from "node:fs";\nimport { join } from "node:path";\nreadFileSync(join(import.meta.dir, "../../../scripts/check-names.ts"), "utf8");\n',
    ],
    [
      "new URL from import.meta.url into declared scripts input",
      'const target = new URL("../../../scripts/check-names.ts", import.meta.url);\nvoid target;\n',
    ],
  ])(
    "admits package-leaving reference covered by inputs: %s",
    (_label, body) => {
      git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
      const config = readTurboInputs(
        join(workspaceRoot, "turbo.json"),
        join(workspaceRoot, "packages/repository-checks/turbo.json"),
      );
      expect(rootReadProblems(syntheticSource(body), config)).toEqual([]);
    },
  );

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
