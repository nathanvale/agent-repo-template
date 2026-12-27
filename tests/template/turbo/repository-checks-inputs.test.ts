import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  invoke,
  requireSuccess,
  runIn,
  stageGeneratedRepository,
} from "../../support/bootstrap-cli-fixture.ts";
import { git } from "../../support/git-fixture.ts";
import { generatedCheckBound, processWatchdog } from "../../support/process.ts";
import {
  readTurboInputs,
  rootReadProblems,
} from "../../support/repository-checks-root-reads.ts";
import { testFolder } from "../../support/test-folder.ts";
import { jsonObject, turbo } from "../../support/turbo-fixture.ts";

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

function collectTestFiles(folder: string): ReadonlyMap<string, string> {
  const entries = readdirSync(folder, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .toSorted();
  return new Map(
    entries.map((path) => [path, readFileSync(join(folder, path), "utf8")]),
  );
}

function affectedTaskIds(root: string): readonly string[] {
  const outcome = turbo(
    root,
    ["run", "build", "test", "--affected", "--dry=json"],
    { TURBO_SCM_BASE: "origin/main" },
  );
  if (outcome.exitCode !== 0) {
    throw new Error(
      `turbo run build test --affected --dry=json exited ${outcome.exitCode}: ${outcome.stderr}${outcome.stdout}`,
    );
  }
  const report = jsonObject(
    JSON.parse(outcome.stdout.slice(outcome.stdout.indexOf("{"))),
  );
  const tasks = Array.isArray(report.tasks) ? report.tasks : [];
  return tasks
    .map((task) => String(Reflect.get(Object(task), "taskId")))
    .toSorted();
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
        const target = join(workspaceRoot, row.change.path);
        writeFileSync(
          target,
          `${readFileSync(target, "utf8")}${row.change.suffix}`,
        );
        git(workspaceRoot, "add", "--", row.change.path);
        git(
          workspaceRoot,
          "commit",
          "--quiet",
          "--no-verify",
          "-m",
          `chore: touch ${row.change.path}`,
        );
      } else if (row.change.kind === "write") {
        const target = join(workspaceRoot, row.change.path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, row.change.content);
        git(workspaceRoot, "add", "--", row.change.path);
        git(
          workspaceRoot,
          "commit",
          "--quiet",
          "--no-verify",
          "-m",
          `chore: write ${row.change.path}`,
        );
      }
      const tasks = affectedTaskIds(workspaceRoot);
      if (row.expectNoTasks === true) {
        expect(tasks).toEqual([]);
      } else {
        expect(tasks.includes(REPOSITORY_CHECKS_TEST)).toBe(
          row.selectsRepositoryChecks,
        );
      }
    },
    processWatchdog(2),
  );

  test(
    "breaking scripts/check-gated-paths.ts fails the real --affected run without --force or a cache hit",
    async () => {
      git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
      requireSuccess(
        await runIn(workspaceRoot, ["install", "--frozen-lockfile"], {}),
        "bun install --frozen-lockfile in workspace-inputs",
      );
      const target = join(workspaceRoot, "scripts/check-gated-paths.ts");
      const original = readFileSync(target, "utf8");
      const broken = original.replace("adds no changeset", "adds no note");
      expect(broken).not.toBe(original);
      writeFileSync(target, broken);
      git(workspaceRoot, "add", "--", "scripts/check-gated-paths.ts");
      git(
        workspaceRoot,
        "commit",
        "--quiet",
        "--no-verify",
        "-m",
        "fix: break check-gated-paths refusal text",
      );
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

  test("every root path read by packages/repository-checks tests is covered by tasks.test.inputs or globalDependencies", () => {
    git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
    const testFiles = collectTestFiles(
      join(workspaceRoot, "packages/repository-checks/tests"),
    );
    expect([...testFiles.keys()]).toEqual([
      "changeset-action.test.ts",
      "entry-files.test.ts",
      "git-fixture.test.ts",
      "pointer-skills.test.ts",
      "support/git-fixture.ts",
    ]);
    const config = readTurboInputs(
      join(workspaceRoot, "turbo.json"),
      join(workspaceRoot, "packages/repository-checks/turbo.json"),
    );
    expect(rootReadProblems(testFiles, config)).toEqual([]);
  });

  test("the root-read class check refuses unlisted root reads and unrecognized repositoryRoot() consumers, and admits generated paths matching declared inputs", () => {
    git(workspaceRoot, "checkout", "--quiet", "--detach", baseCommit);
    const config = readTurboInputs(
      join(workspaceRoot, "turbo.json"),
      join(workspaceRoot, "packages/repository-checks/turbo.json"),
    );
    const admittedPaths = [
      "scripts/check-names.ts",
      "scripts/commit-labels/labels.ts",
      "scripts/nested/deep/tool.ts",
      "package.json",
      ".agents/skills/agent-cli-kernel/SKILL.md",
      ".agents/skills/verify-cli/SKILL.md",
      ".changeset/sample.md",
      ".changeset/pre/sample.md",
      "bun.lock",
      "node_modules/agent-cli-kernel/.bun-tag",
    ];
    for (const path of admittedPaths) {
      const synthetic = new Map([
        [
          "synthetic.test.ts",
          `import { join } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst p = join(repositoryRoot(), ${JSON.stringify(path)});\n`,
        ],
      ]);
      expect(rootReadProblems(synthetic, config), path).toEqual([]);
    }

    const unlistedPaths = [
      "README.md",
      "docs/guide.md",
      "config/test-rules.mjs",
      ".github/workflows/ci.yml",
      "GLOSSARY.md",
    ];
    for (const path of unlistedPaths) {
      const synthetic = new Map([
        [
          "synthetic.test.ts",
          `import { join } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst p = join(repositoryRoot(), ${JSON.stringify(path)});\n`,
        ],
      ]);
      expect(rootReadProblems(synthetic, config), path).toEqual([
        `synthetic.test.ts reads root path "${path}", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.`,
      ]);
    }

    const chainedUnlisted = new Map([
      [
        "chained.test.ts",
        'import { join } from "node:path";\nimport { repositoryRoot } from "@repo/test-support";\nconst root = repositoryRoot();\nconst dir = join(root, "config");\nconst file = join(dir, "rules.mjs");\n',
      ],
    ]);
    expect(rootReadProblems(chainedUnlisted, config)).toEqual([
      'chained.test.ts reads root path "config", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.',
      'chained.test.ts reads root path "config/rules.mjs", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.',
    ]);

    const unrecognizedConsumer = new Map([
      [
        "unknown.test.ts",
        'import { repositoryRoot } from "@repo/test-support";\nconst root = repositoryRoot();\ninspectRoot(root);\n',
      ],
    ]);
    expect(rootReadProblems(unrecognizedConsumer, config)).toEqual([
      "unknown.test.ts passes repositoryRoot() to unrecognized expression inspectRoot(root), so its root input cannot be verified.",
    ]);
  });
});
