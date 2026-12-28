import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { labelRefusals } from "../../../src/commits/labels.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { asRecord, own } from "../../support/workflow-document.ts";
import {
  commitIn,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const cli = join(ROOT, "src", "cli.ts");

function repositoryWith(subject: string, changes: Record<string, string>) {
  const repo = testFolder("commit-labels-");
  initRepository(repo);
  const base = commitIn(repo, "chore: base", {
    "src/a.ts": "export const a = 1;\n",
    "tests/a.test.ts": "test-a\n",
  });
  const planted = commitIn(repo, subject, changes);
  return { repo, base, planted };
}

function runLabels(
  repo: string,
  base: string,
  extraEnv: Readonly<Record<string, string>> = {},
) {
  const env: Record<string, string | undefined> = {
    ...inherited(),
    ...gitEnv,
    ...extraEnv,
  };
  if (!("PR_TITLE" in extraEnv)) delete env["PR_TITLE"];
  const ran = Bun.spawnSync(
    [
      process.execPath,
      cli,
      "commits",
      "labels",
      "--root",
      repo,
      "--base",
      base,
      "--json",
    ],
    {
      cwd: ROOT,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    },
  );
  const parsed: unknown = JSON.parse(ran.stdout.toString());
  const result: unknown = Reflect.get(Object(parsed), "result");
  return {
    exitCode: ran.exitCode,
    message: String(Reflect.get(Object(parsed), "message")),
    causeCode: String(Reflect.get(Object(result), "causeCode")),
  };
}

function runGeneratedLabels(
  repo: string,
  base: string,
  extraEnv: Readonly<Record<string, string>> = {},
) {
  mkdirSync(join(repo, "scripts", "commit-labels"), { recursive: true });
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
  cpSync(
    join(ROOT, "scripts/process-runner.ts"),
    join(repo, "scripts/process-runner.ts"),
  );
  const env: Record<string, string | undefined> = {
    ...inherited(),
    ...gitEnv,
    BASE: base,
    ...extraEnv,
  };
  if (!("PR_TITLE" in extraEnv)) delete env["PR_TITLE"];
  const ran = Bun.spawnSync(
    [process.execPath, "scripts/check-commit-labels.ts"],
    {
      cwd: repo,
      env,
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30_000,
    },
  );
  return {
    exitCode: ran.exitCode,
    stderr: ran.stderr.toString(),
  };
}

function runCheckBranchWithFakeBun(eventName: string | undefined) {
  const raw: unknown = JSON.parse(
    readFileSync(
      join(ROOT, "generated-repository/settings/package.json"),
      "utf8",
    ),
  );
  const scripts: unknown = Reflect.get(Object(raw), "scripts");
  const checkBranch = String(Reflect.get(Object(scripts), "check:branch"));
  const folder = testFolder("commit-labels-branch-");
  const binDir = join(folder, "bin");
  const logFile = join(folder, "calls.log");
  mkdirSync(binDir, { recursive: true });
  const fakeBun = join(binDir, "bun");
  writeFileSync(fakeBun, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${logFile}"\n`);
  chmodSync(fakeBun, 0o755);
  const env: Record<string, string | undefined> = {
    ...inherited(),
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
    BASE: "origin/main",
  };
  if (eventName === undefined) delete env["EVENT_NAME"];
  else env["EVENT_NAME"] = eventName;
  const ran = Bun.spawnSync(["sh", "-c", checkBranch], {
    cwd: folder,
    env,
    stdout: "pipe",
    stderr: "pipe",
    timeout: 10_000,
  });
  const calls = readFileSync(logFile, "utf8")
    .split("\n")
    .filter((line) => line !== "");
  return { exitCode: ran.exitCode, calls, stderr: ran.stderr.toString() };
}

function recorded(short: string, subject: string, paths: readonly string[]) {
  return { sha: short, short, subject, paths };
}

describe("the Commit label gate", () => {
  test.each([
    ["tests/a.test.ts", true],
    ["tests/support/git-fixture.ts", true],
    ["tests/planted-faults/patches/x.patch", true],
    ["packages/x/tests/y.ts", true],
    ["src/a.test.ts", true],
    ["src/a.spec.ts", true],
    ["tests/fixtures/bundle/a.json", true],
    ["packages/test-support/src/run.ts", true],
    ["src/a.ts", false],
    ["package.json", false],
    ["src/testing.ts", false],
    ["recorded-hits/fallow-health.json", false],
  ])(
    "a test commit changing only %p counts it as a test path: %p",
    (path, expected) => {
      const refusals = labelRefusals([
        recorded("abc1234", "test: change", [path]),
      ]);
      expect(refusals.length === 0).toBe(expected);
    },
  );

  test("refuses a planted test commit that touches src and names the commit and only the offending path", () => {
    const { repo, base, planted } = repositoryWith(
      "test(gate): plant a guard removal",
      {
        "src/a.ts": "export const a = 2;\n",
        "tests/a.test.ts": "test-a changed\n",
      },
    );
    const ran = runLabels(repo, base.sha);
    expect(ran.exitCode, ran.message).toBe(3);
    expect(ran.causeCode).toBe("DOMAIN_COMMIT_LABELS_BROKEN");
    expect(ran.message).toContain(planted.short);
    expect(ran.message).toContain("test(gate): plant a guard removal");
    expect(ran.message).toContain("non-test paths: src/a.ts.");
    expect(ran.message).not.toContain("tests/a.test.ts");
    expect(ran.message).toContain("Repair: ");
  });

  test("passes a test commit that changes test paths only", () => {
    const { repo, base } = repositoryWith("test: cover the guard", {
      "tests/a.test.ts": "test-a changed\n",
      "tests/support/helper.ts": "export {};\n",
    });
    const ran = runLabels(repo, base.sha);
    expect(ran.exitCode, ran.message).toBe(0);
    expect(ran.causeCode).toBe("SUCCESS_UNCHANGED");
  });

  test("passes a non-test label that changes src", () => {
    const { repo, base } = repositoryWith("fix: change a", {
      "src/a.ts": "export const a = 3;\n",
    });
    const ran = runLabels(repo, base.sha);
    expect(ran.exitCode, ran.message).toBe(0);
  });

  test("refuses an unresolvable base with a git Repair", () => {
    const { repo } = repositoryWith("test: cover", {
      "tests/b.test.ts": "b\n",
    });
    const ran = runLabels(repo, "no-such-revision");
    expect(ran.causeCode).toBe("DOMAIN_COMMIT_LABELS_GIT_FAILED");
    expect(ran.message).toContain("Repair: ");
  });

  test("catches agent-cli-kernel 8181eded, a test commit that removed a guard in writeRootedFile", () => {
    const refusals = labelRefusals([
      recorded(
        "8181eded",
        "test(planted-faults): record rooted-write rechecks, temp cleanup, and shared refusals",
        [
          "kernel/src/shared/rooted-file.ts",
          "tests/kernel/rooted-file.test.ts",
          "tests/planted-faults/fault-records/1c6e1d63-rooted-write-linked-folder.json",
          "tests/planted-faults/patches/1c6e1d63-rooted-write-linked-folder.patch",
          "tests/planted-faults/patches/cf726be4-rooted-write-sync.patch",
        ],
      ),
    ]);
    expect(refusals.map((each) => each.nonTestPaths)).toEqual([
      ["kernel/src/shared/rooted-file.ts"],
    ]);
  });

  test("catches agent-repo-template 6468ef6b, a test commit that changed production rules", () => {
    const refusals = labelRefusals([
      recorded(
        "6468ef6b",
        "test(planted-faults): plant the ignored-name and unreadable changeset faults, drop the redundant README fault",
        [
          "src/changesets/rules.ts",
          "tests/planted-faults/fault-records.json",
          "tests/planted-faults/patches/front-door-gate-ignored-names.patch",
          "tests/planted-faults/patches/front-door-gate-readme.patch",
          "tests/planted-faults/patches/front-door-gate-unreadable-counted.patch",
          "tests/planted-faults/patches/front-door-gate-unreadable-repair.patch",
        ],
      ),
    ]);
    expect(refusals.map((each) => each.nonTestPaths)).toEqual([
      ["src/changesets/rules.ts"],
    ]);
  });

  test("the generated repository's check:commit-labels script refuses the same planted commit", () => {
    const { repo, base, planted } = repositoryWith(
      "test: plant a guard removal",
      { "src/a.ts": "export const a = 4;\n" },
    );
    const ran = runGeneratedLabels(repo, base.sha);
    expect(ran.exitCode, ran.stderr).toBe(1);
    expect(ran.stderr).toContain(planted.short);
    expect(ran.stderr).toContain("non-test paths: src/a.ts.");
    expect(ran.stderr).toContain("Repair: ");
  });

  test("refuses a test-labelled pull request title over a range that changes src, naming the title and offending paths", () => {
    const { repo, base } = repositoryWith("fix: guard a", {
      "src/a.ts": "export const a = 2;\n",
    });
    commitIn(repo, "test: cover the guard", {
      "tests/a.test.ts": "test-a covered\n",
    });
    const first = runLabels(repo, base.sha);
    expect(first.exitCode, first.message).toBe(0);

    const ran = runLabels(repo, base.sha, {
      PR_TITLE: "test: cover the guard",
    });
    expect(ran.exitCode, ran.message).toBe(3);
    expect(ran.causeCode).toBe("DOMAIN_COMMIT_LABELS_BROKEN");
    expect(ran.message).toContain("test: cover the guard");
    expect(ran.message).toContain("non-test paths: src/a.ts.");
    expect(ran.message).not.toContain("tests/a.test.ts");
    expect(ran.message).toContain("Repair: ");

    const generated = runGeneratedLabels(repo, base.sha, {
      PR_TITLE: "test: cover the guard",
    });
    expect(generated.exitCode, generated.stderr).toBe(1);
    expect(generated.stderr).toContain("test: cover the guard");
    expect(generated.stderr).toContain("non-test paths: src/a.ts.");
    expect(generated.stderr).not.toContain("tests/a.test.ts");
    expect(generated.stderr).toContain("Repair: ");
  });

  test("passes a test-labelled pull request title over test-only paths", () => {
    const { repo, base } = repositoryWith("test: cover the guard", {
      "tests/a.test.ts": "test-a changed\n",
      "tests/support/helper.ts": "export {};\n",
    });
    const ran = runLabels(repo, base.sha, {
      PR_TITLE: "test: cover the guard",
    });
    expect(ran.exitCode, ran.message).toBe(0);
    expect(ran.causeCode).toBe("SUCCESS_UNCHANGED");

    const generated = runGeneratedLabels(repo, base.sha, {
      PR_TITLE: "test: cover the guard",
    });
    expect(generated.exitCode, generated.stderr).toBe(0);
    expect(generated.stderr).toBe("");
  });

  test("generated check:branch skips check:commit-labels on push events and runs it on pull requests", () => {
    const pullRequest = runCheckBranchWithFakeBun("pull_request");
    expect(pullRequest.exitCode, pullRequest.stderr).toBe(0);
    expect(pullRequest.calls).toContain("run check:commit-labels");

    const localDefault = runCheckBranchWithFakeBun(undefined);
    expect(localDefault.exitCode, localDefault.stderr).toBe(0);
    expect(localDefault.calls).toContain("run check:commit-labels");

    const push = runCheckBranchWithFakeBun("push");
    expect(push.exitCode, push.stderr).toBe(0);
    expect(push.calls).not.toContain("run check:commit-labels");
  });

  test("both Hosted check workflows forward PR_TITLE to the Commit label gate", () => {
    const templateCi = readFileSync(
      join(ROOT, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(templateCi).toContain(
      "- name: Commit labels\n        if: github.event_name == 'pull_request'\n        env:\n          PR_TITLE: ${{ github.event.pull_request.title }}\n        run: bun src/cli.ts commits labels",
    );
    const generatedCi = readFileSync(
      join(ROOT, "generated-repository/hosted-check/ci.yml"),
      "utf8",
    );
    expect(generatedCi).toContain(
      "PR_TITLE: ${{ github.event.pull_request.title }}",
    );
  });

  test("every Hosted check workflow reruns on pull_request edited so title renames recheck Commit labels, and an edit never cancels the live run", () => {
    for (const workflowPath of [
      ".github/workflows/ci.yml",
      "generated-repository/hosted-check/ci.yml",
      "generated-repository/overlay/.github/workflows/hosted-check.yml",
    ]) {
      const parsed = asRecord(
        Bun.YAML.parse(readFileSync(join(ROOT, workflowPath), "utf8")),
      );
      const on = parsed === undefined ? undefined : asRecord(own(parsed, "on"));
      const pullRequest =
        on === undefined ? undefined : asRecord(own(on, "pull_request"));
      const types =
        pullRequest === undefined ? undefined : own(pullRequest, "types");
      expect(types, workflowPath).toEqual([
        "opened",
        "synchronize",
        "reopened",
        "edited",
      ]);
      const concurrency =
        parsed === undefined ? undefined : asRecord(own(parsed, "concurrency"));
      expect(
        concurrency === undefined
          ? undefined
          : own(concurrency, "cancel-in-progress"),
        workflowPath,
      ).toBe("${{ github.event.action != 'edited' }}");
    }
  });

  test("ignores inherited GIT_DIR and GIT_INDEX_FILE pointing at a different repository", () => {
    const { repo, base, planted } = repositoryWith(
      "test(gate): plant a guard removal",
      { "src/a.ts": "export const a = 5;\n" },
    );
    const foreign = testFolder("commit-labels-foreign-");
    initRepository(foreign);
    commitIn(foreign, "chore: foreign", { "README.md": "foreign\n" });
    const foreignEnv = {
      GIT_DIR: join(foreign, ".git"),
      GIT_WORK_TREE: foreign,
      GIT_INDEX_FILE: join(foreign, ".git", "index"),
    };

    const ran = runLabels(repo, base.sha, foreignEnv);
    expect(ran.exitCode, ran.message).toBe(3);
    expect(ran.causeCode).toBe("DOMAIN_COMMIT_LABELS_BROKEN");
    expect(ran.message).toContain(planted.short);
    expect(ran.message).toContain("non-test paths: src/a.ts.");

    const generated = runGeneratedLabels(repo, base.sha, foreignEnv);
    expect(generated.exitCode, generated.stderr).toBe(1);
    expect(generated.stderr).toContain(planted.short);
    expect(generated.stderr).toContain("non-test paths: src/a.ts.");
  });
});
