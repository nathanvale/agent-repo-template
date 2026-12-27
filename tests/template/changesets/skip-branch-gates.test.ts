import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { parsePackage } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();
const ROOT = join(import.meta.dir, "../../..");
const expectedCheckScript =
  "bun run check:static && bun run --silent check:skip-branch-gates && turbo run build test --output-logs=errors-only && bun run --silent check:skip-branch-gates --notice";
const skippedGatesList =
  "(changesets, recorded health sizes, names against the base, commit labels and template-owned paths)";

function withScripts(root: string): string {
  const files: ReadonlyArray<readonly [string, string]> = [
    [
      "scripts/skip-branch-gates.ts",
      "generated-repository/scripts/skip-branch-gates.ts",
    ],
    ["scripts/branch-base.ts", "generated-repository/scripts/branch-base.ts"],
    [
      "scripts/fallow-process.ts",
      "generated-repository/scripts/fallow-process.ts",
    ],
    ["scripts/strict-text.ts", "generated-repository/scripts/strict-text.ts"],
    [
      "scripts/refusal-entry.ts",
      "generated-repository/scripts/refusal-entry.ts",
    ],
    ["scripts/git-environment.ts", "scripts/git-environment.ts"],
  ];
  for (const [into, from] of files) {
    const source = join(ROOT, from);
    if (existsSync(source)) write(root, into, readFileSync(source, "utf8"));
  }
  const generatedPackage = parsePackage(
    readFileSync(
      join(ROOT, "generated-repository/settings/package.json"),
      "utf8",
    ),
  );
  write(
    root,
    "package.json",
    `${JSON.stringify(
      {
        name: "fixture-repo",
        private: true,
        scripts: {
          check: generatedPackage.scripts.check,
          "check:static": "bun -e \"console.log('STATIC_OK')\"",
          "check:skip-branch-gates":
            generatedPackage.scripts["check:skip-branch-gates"],
          "check:branch":
            "bun -e \"console.log('BRANCH_GATES_RAN:' + (process.env.BASE ?? '<unset>'))\"",
        },
      },
      null,
      2,
    )}\n`,
  );
  return root;
}

function withFakeTurbo(root: string): string {
  const binDir = join(root, "fake-bin");
  const turboPath = join(binDir, "turbo");
  write(
    root,
    "fake-bin/turbo",
    "#!/bin/sh\necho 'Tasks: 2 successful, 2 total'\nexit 0\n",
  );
  chmodSync(turboPath, 0o755);
  return binDir;
}

function repository(withBase: boolean): string {
  const repo = join(folder("skip-branch-gates-"), "repo");
  initRepository(repo);
  const { sha } = commitIn(repo, "base", { "README.md": "base\n" });
  if (withBase) git(repo, "update-ref", "refs/remotes/origin/main", sha);
  return withScripts(repo);
}

function runSkip(
  root: string,
  extra: Readonly<Record<string, string | undefined>> = {},
  args: readonly string[] = [],
) {
  return spawnBounded(
    [process.execPath, "scripts/skip-branch-gates.ts", ...args],
    {
      cwd: root,
      env: {
        ...inherited(),
        ...gitEnv,
        BASE: undefined,
        BRANCH_GATES: undefined,
        NO_COLOR: "1",
        ...extra,
      },
      processGroup: true,
    },
  );
}

function runCheckScript(
  root: string,
  extra: Readonly<Record<string, string | undefined>> = {},
) {
  const binDir = withFakeTurbo(root);
  const currentPath = process.env.PATH ?? "";
  return spawnBounded(
    ["sh", "-c", '"$1" run check 2>&1', "sh", process.execPath],
    {
      cwd: root,
      env: {
        ...inherited(),
        ...gitEnv,
        PATH: `${binDir}${delimiter}${currentPath}`,
        BASE: undefined,
        BRANCH_GATES: undefined,
        NO_COLOR: "1",
        ...extra,
      },
      processGroup: true,
    },
  );
}

test(
  "a repository with no base skips the branch gates with a notice naming each skipped gate",
  async () => {
    const repo = repository(false);
    const run = await runSkip(repo);
    expect(run.exit, run.stderr).toBe(0);
    expect(run.stdout).toBe("");
    const noticeRun = await runSkip(repo, {}, ["--notice"]);
    expect(noticeRun.exit, noticeRun.stderr).toBe(0);
    expect(noticeRun.stderr).toContain(
      `Notice: incomplete: branch gates skipped ${skippedGatesList}`,
    );
    expect(noticeRun.stderr).toContain("git push -u origin main");
    expect(noticeRun.stderr).toContain("BASE=<commit>");
  },
  processWatchdog(2),
);

test(
  "a repository whose base exists runs the branch gates",
  async () => {
    const run = await runSkip(repository(true));
    expect(run.exit, run.stderr).toBe(0);
    expect(run.stdout).toContain("BRANCH_GATES_RAN:<unset>");
  },
  processWatchdog(2),
);

test(
  "Case 1: an explicit BASE that exists runs the branch gates even with no origin/main",
  async () => {
    const repo = repository(false);
    const head = git(repo, "rev-parse", "HEAD");
    const run = await runSkip(repo, { BASE: head });
    expect(run.exit, run.stderr).toBe(0);
    expect(run.stdout).toContain(`BRANCH_GATES_RAN:${head}`);
  },
  processWatchdog(2),
);

test(
  "Case 1: an explicit BASE that does not resolve refuses non-zero with a repair line",
  async () => {
    const run = await runSkip(repository(true), { BASE: "gone" });
    expect(run.exit, run.stderr).toBe(1);
    expect(run.stderr).toContain("gone");
    expect(run.stderr).toContain("Repair:");
    expect(run.stdout).not.toContain("BRANCH_GATES_RAN");
  },
  processWatchdog(2),
);

test(
  "Case 3: a non-main branch with local main and no origin/main runs branch gates against the local main merge base",
  async () => {
    const repo = repository(false);
    const first = git(repo, "rev-parse", "HEAD");
    const { sha: mainSha } = commitIn(repo, "feat: second commit on main", {
      "main.txt": "two\n",
    });
    expect(mainSha).not.toBe(first);
    git(repo, "switch", "--quiet", "-c", "feature");
    commitIn(repo, "feat: branch work", { "feature.txt": "work\n" });
    const run = await runSkip(repo);
    expect(run.exit, run.stderr).toBe(0);
    expect(run.stdout).toContain(`BRANCH_GATES_RAN:${mainSha}`);
    expect(run.stderr).toContain(
      `the branch gates compare with the local main merge base ${mainSha}`,
    );
  },
  processWatchdog(2),
);

test(
  "Case 4: main with no origin/main and more than one commit runs branch gates against the first commit",
  async () => {
    const repo = repository(false);
    const firstSha = git(repo, "rev-parse", "HEAD");
    commitIn(repo, "feat: second commit", { "second.txt": "two\n" });
    const run = await runSkip(repo);
    expect(run.exit, run.stderr).toBe(0);
    expect(run.stdout).toContain(`BRANCH_GATES_RAN:${firstSha}`);
  },
  processWatchdog(2),
);

test(
  "Case 5: a non-main branch at local main with nothing to compare skips branch gates and prints the notice",
  async () => {
    const repo = repository(false);
    git(repo, "switch", "--quiet", "-c", "feature");
    const run = await runSkip(repo);
    expect(run.exit, run.stderr).toBe(0);
    expect(run.stdout).toBe("");
    const noticeRun = await runSkip(repo, {}, ["--notice"]);
    expect(noticeRun.exit, noticeRun.stderr).toBe(0);
    expect(noticeRun.stderr).toContain(
      `Notice: incomplete: branch gates skipped ${skippedGatesList}`,
    );
  },
  processWatchdog(2),
);

test.each(["topic", "master"])(
  "Case 4: a %s branch with commits and neither origin/main nor local main runs branch gates against the first commit and names it",
  async (branch) => {
    const repo = repository(false);
    const first = git(repo, "rev-parse", "HEAD");
    git(repo, "branch", "-m", "main", branch);
    commitIn(repo, "feat: second commit", { "second.txt": "two\n" });
    commitIn(repo, "feat: third commit", { "third.txt": "three\n" });
    const run = await runSkip(repo);
    expect(run.exit, run.stderr).toBe(0);
    expect(run.stdout).toContain(`BRANCH_GATES_RAN:${first}`);
    expect(run.stderr).toContain(
      `origin/main is missing, so the branch gates compare with the first commit ${first}`,
    );
  },
  processWatchdog(2),
);

test(
  "Case 6: a shallow clone with no origin/main refuses non-zero, naming git fetch --unshallow and BASE=<commit>",
  async () => {
    const source = repository(false);
    commitIn(source, "feat: second commit", { "second.txt": "two\n" });
    commitIn(source, "feat: third commit", { "third.txt": "three\n" });
    const clone = join(folder("skip-branch-gates-shallow-"), "repo");
    git(source, "clone", "--quiet", "--depth", "1", `file://${source}`, clone);
    git(clone, "remote", "remove", "origin");
    git(clone, "branch", "-m", "main", "topic");
    commitIn(clone, "feat: fourth commit", { "fourth.txt": "four\n" });
    const run = await runSkip(withScripts(clone));
    expect(run.exit, run.stderr).toBe(1);
    expect(run.stderr).toContain("shallow");
    expect(run.stderr).toContain("git fetch --unshallow");
    expect(run.stderr).toContain("BASE=<commit>");
    expect(run.stdout).not.toContain("BRANCH_GATES_RAN");
  },
  processWatchdog(2),
);

test(
  "Case 6: main with several root commits and no origin/main refuses non-zero naming BASE=<commit>",
  async () => {
    const repo = repository(false);
    git(repo, "switch", "--quiet", "--orphan", "other-root");
    commitIn(repo, "second root", { "other.txt": "other\n" });
    git(repo, "switch", "--quiet", "main");
    git(
      repo,
      "merge",
      "--quiet",
      "--allow-unrelated-histories",
      "other-root",
      "-m",
      "merge roots",
    );
    const run = await runSkip(repo);
    expect(run.exit, run.stderr).toBe(1);
    expect(run.stderr).toContain("BASE=<commit>");
    expect(run.stderr).toContain("Repair:");
  },
  processWatchdog(2),
);

test(
  "Case 6: a non-main branch whose local main shares no history refuses non-zero naming BASE=<commit>",
  async () => {
    const repo = repository(false);
    git(repo, "switch", "--quiet", "--orphan", "orphan-branch");
    commitIn(repo, "orphan root", { "orphan.txt": "orphan\n" });
    commitIn(repo, "orphan second", { "orphan2.txt": "orphan2\n" });
    const run = await runSkip(repo);
    expect(run.exit, run.stderr).toBe(1);
    expect(run.stderr).toContain("BASE=<commit>");
    expect(run.stderr).toContain("Repair:");
  },
  processWatchdog(2),
);

test(
  "BRANCH_GATES=required runs the branch gates when the base is missing, so they refuse",
  async () => {
    const repo = repository(false);
    const run = await runSkip(repo, { BRANCH_GATES: "required" });
    expect(run.exit, run.stderr).toBe(0);
    expect(run.stdout).toContain("BRANCH_GATES_RAN:<unset>");
    const noticeRun = await runSkip(repo, { BRANCH_GATES: "required" }, [
      "--notice",
    ]);
    expect(noticeRun.exit, noticeRun.stderr).toBe(0);
    expect(noticeRun.stderr).toBe("");
  },
  processWatchdog(2),
);

test(
  "a folder that is not a git repository refuses non-zero with a repair line",
  async () => {
    const plain = withScripts(folder("skip-branch-gates-plain-"));
    const run = await runSkip(plain);
    expect(run.exit, run.stderr).toBe(1);
    expect(run.stderr).toContain("Repair:");
  },
  processWatchdog(2),
);

test(
  "the real check script prints the incomplete skip notice as its very last line when nothing is comparable",
  async () => {
    const repo = repository(false);
    const run = await runCheckScript(repo);
    expect(run.exit, `${run.stderr}${run.stdout}`).toBe(0);
    expect(run.stdout).toContain("STATIC_OK");
    expect(run.stdout).toContain("Tasks: 2 successful, 2 total");
    expect(run.stdout).not.toContain("BRANCH_GATES_RAN");
    const lines = run.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    expect(lines.at(-1)).toContain(
      `Notice: incomplete: branch gates skipped ${skippedGatesList}`,
    );
  },
  processWatchdog(2),
);

test("the generated check runs the branch gates after the static checks and before build and test, and check:pr requires them", () => {
  const { scripts } = parsePackage(
    readFileSync(
      join(ROOT, "generated-repository/settings/package.json"),
      "utf8",
    ),
  );
  expect(scripts.check).toBe(expectedCheckScript);
  expect(scripts["check:pr"]).toBe("BRANCH_GATES=required bun run check");
  expect(scripts["check:skip-branch-gates"]).toBe(
    "bun scripts/skip-branch-gates.ts",
  );
});

describe("topology matrix for branch base resolution", () => {
  type TopologyCase = {
    readonly label: string;
    readonly setup: (repo: string) => {
      readonly env?: Readonly<Record<string, string>>;
      readonly expected:
        | { readonly kind: "runs"; readonly base: string }
        | { readonly kind: "skips" }
        | { readonly kind: "refuses" };
    };
  };

  const cases: readonly TopologyCase[] = [
    {
      label: "main, 1 commit, origin/main present",
      setup: (repo) => {
        const first = git(repo, "rev-parse", "HEAD");
        git(repo, "update-ref", "refs/remotes/origin/main", first);
        return { expected: { kind: "runs", base: "<unset>" } };
      },
    },
    {
      label: "main, 1 commit, no origin/main",
      setup: () => ({ expected: { kind: "skips" } }),
    },
    {
      label: "main, 2 commits, no origin/main",
      setup: (repo) => {
        const first = git(repo, "rev-parse", "HEAD");
        commitIn(repo, "c2", { "a.txt": "2\n" });
        return { expected: { kind: "runs", base: first } };
      },
    },
    {
      label: "main, 3 commits, no origin/main",
      setup: (repo) => {
        const first = git(repo, "rev-parse", "HEAD");
        commitIn(repo, "c2", { "a.txt": "2\n" });
        commitIn(repo, "c3", { "a.txt": "3\n" });
        return { expected: { kind: "runs", base: first } };
      },
    },
    {
      label: "feature at local main, no origin/main",
      setup: (repo) => {
        git(repo, "switch", "--quiet", "-c", "feature");
        return { expected: { kind: "skips" } };
      },
    },
    {
      label: "feature 2 commits ahead of local main, no origin/main",
      setup: (repo) => {
        const mainSha = git(repo, "rev-parse", "HEAD");
        git(repo, "switch", "--quiet", "-c", "feature");
        commitIn(repo, "f1", { "f.txt": "1\n" });
        commitIn(repo, "f2", { "f.txt": "2\n" });
        return { expected: { kind: "runs", base: mainSha } };
      },
    },
    {
      label:
        "feature 1 commit ahead while local main also moved, no origin/main",
      setup: (repo) => {
        const forkSha = git(repo, "rev-parse", "HEAD");
        git(repo, "switch", "--quiet", "-c", "feature");
        commitIn(repo, "f1", { "f.txt": "1\n" });
        git(repo, "switch", "--quiet", "main");
        commitIn(repo, "m2", { "m.txt": "2\n" });
        git(repo, "switch", "--quiet", "feature");
        return { expected: { kind: "runs", base: forkSha } };
      },
    },
    {
      label: "non-main branch, 1 commit, no local main, no origin/main",
      setup: (repo) => {
        git(repo, "branch", "-m", "main", "topic");
        return { expected: { kind: "skips" } };
      },
    },
    {
      label: "non-main branch, 2 commits, no local main, no origin/main",
      setup: (repo) => {
        const first = git(repo, "rev-parse", "HEAD");
        git(repo, "branch", "-m", "main", "topic");
        commitIn(repo, "t2", { "t.txt": "2\n" });
        return { expected: { kind: "runs", base: first } };
      },
    },
    {
      label: "detached HEAD 1 commit ahead of local main, no origin/main",
      setup: (repo) => {
        const mainSha = git(repo, "rev-parse", "HEAD");
        git(repo, "checkout", "--quiet", "--detach", "HEAD");
        commitIn(repo, "d1", { "d.txt": "1\n" });
        return { expected: { kind: "runs", base: mainSha } };
      },
    },
    {
      label: "explicit BASE overrides local main and origin/main",
      setup: (repo) => {
        const first = git(repo, "rev-parse", "HEAD");
        const second = commitIn(repo, "c2", { "a.txt": "2\n" }).sha;
        git(repo, "update-ref", "refs/remotes/origin/main", second);
        return {
          env: { BASE: first },
          expected: { kind: "runs", base: first },
        };
      },
    },
    {
      label: "explicit BASE invalid refuses even when origin/main exists",
      setup: (repo) => {
        git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
        return {
          env: { BASE: "missing-ref" },
          expected: { kind: "refuses" },
        };
      },
    },
  ];

  test.each(cases.map((entry) => [entry.label, entry] as const))(
    "%s",
    async (_label, entry) => {
      const repo = repository(false);
      const { env = {}, expected } = entry.setup(repo);
      const run = await runSkip(repo, env);
      switch (expected.kind) {
        case "runs":
          expect(run.exit, run.stderr).toBe(0);
          expect(run.stdout).toContain(`BRANCH_GATES_RAN:${expected.base}`);
          break;
        case "skips":
          expect(run.exit, run.stderr).toBe(0);
          expect(run.stdout).toBe("");
          break;
        case "refuses":
          expect(run.exit, run.stderr).toBe(1);
          expect(run.stderr).toContain("Repair:");
          break;
      }
    },
    processWatchdog(2),
  );
});
