import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const hookSources = {
  template: ".githooks/commit-msg",
  generated: "generated-repository/settings/.githooks/commit-msg",
} as const;
type HookSource = keyof typeof hookSources;

const templateCopies = [
  ["src", "src"],
  ["scripts", "scripts"],
  ["tests/support", "tests/support"],
  [
    "generated-repository/scripts/refusal-entry.ts",
    "generated-repository/scripts/refusal-entry.ts",
  ],
  [
    "generated-repository/scripts/branch-changes.ts",
    "generated-repository/scripts/branch-changes.ts",
  ],
  [
    "generated-repository/scripts/bounded-git.ts",
    "generated-repository/scripts/bounded-git.ts",
  ],
  [
    "generated-repository/scripts/strict-text.ts",
    "generated-repository/scripts/strict-text.ts",
  ],
  [
    "generated-repository/scripts/toolchain-catalog.ts",
    "generated-repository/scripts/toolchain-catalog.ts",
  ],
  [
    "generated-repository/scripts/toolchain-files.ts",
    "generated-repository/scripts/toolchain-files.ts",
  ],
  [
    "generated-repository/scripts/prose-gate.ts",
    "generated-repository/scripts/prose-gate.ts",
  ],
  [
    "generated-repository/scripts/generated-files.ts",
    "generated-repository/scripts/generated-files.ts",
  ],
  ["package.json", "package.json"],
] as const;

const generatedCopies = [
  [
    "generated-repository/scripts/check-commit-labels.ts",
    "scripts/check-commit-labels.ts",
  ],
  ["src/commits/labels.ts", "scripts/commit-labels/labels.ts"],
  ["scripts/git-environment.ts", "scripts/git-environment.ts"],
  ["generated-repository/scripts/refusal-entry.ts", "scripts/refusal-entry.ts"],
  ["generated-repository/settings/package.json", "package.json"],
] as const;

function hookRepository(source: HookSource): string {
  const repo = testFolder(`commit-label-hook-${source}-`);
  initRepository(repo);
  const copies = source === "template" ? templateCopies : generatedCopies;
  for (const [from, into] of copies)
    cpSync(join(ROOT, from), join(repo, into), { recursive: true });
  if (source === "template")
    symlinkSync(join(ROOT, "node_modules"), join(repo, "node_modules"));
  const hook = join(repo, ".githooks", "commit-msg");
  cpSync(join(ROOT, hookSources[source]), hook);
  chmodSync(hook, statSync(join(ROOT, hookSources[source])).mode);
  git(repo, "config", "core.hooksPath", ".githooks");
  commitIn(repo, "chore: base", {
    "app/a.ts": "export const a = 1;\n",
    "tests/a.test.ts": "test-a\n",
  });
  return repo;
}

function stage(repo: string, changes: Record<string, string>): void {
  for (const [path, content] of Object.entries(changes)) {
    writeFileSync(join(repo, path), content);
    git(repo, "add", "--", path);
  }
}

function commitThroughHook(repo: string, args: readonly string[]) {
  const before = git(repo, "rev-parse", "HEAD");
  const ran = Bun.spawnSync(["git", "commit", "--quiet", ...args], {
    cwd: repo,
    env: {
      ...inherited(),
      ...gitEnv,
      PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`,
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 30_000,
    killSignal: "SIGKILL",
  });
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
    moved: git(repo, "rev-parse", "HEAD") !== before,
  };
}

describe.each(Object.keys(hookSources) as HookSource[])(
  "the commit-msg hook from %s",
  (source) => {
    test("refuses a test-labelled commit that stages a non-test path, naming the path and a Repair, and leaves HEAD where it was", () => {
      const repo = hookRepository(source);
      stage(repo, {
        "app/a.ts": "export const a = 2;\n",
        "tests/a.test.ts": "test-a changed\n",
      });
      const ran = commitThroughHook(repo, ["-m", "test(app): cover a"]);
      expect(ran.exitCode, ran.stderr).not.toBe(0);
      expect(ran.moved).toBe(false);
      expect(ran.stderr).toContain('"test(app): cover a" is labelled `test`');
      expect(ran.stderr).toContain("non-test paths: app/a.ts.");
      expect(ran.stderr).not.toContain("tests/a.test.ts");
      expect(ran.stderr).toContain("Repair: ");
    });

    test("lets a test-labelled commit that stages only test paths through, silently", () => {
      const repo = hookRepository(source);
      stage(repo, { "tests/a.test.ts": "test-a changed\n" });
      const ran = commitThroughHook(repo, ["-m", "test(app): cover a"]);
      expect(ran).toEqual({ exitCode: 0, stdout: "", stderr: "", moved: true });
    });

    test.each([["fix(app): change a"], ["Update a"]])(
      "lets a commit subject %p that promises nothing about test paths through",
      (subject) => {
        const repo = hookRepository(source);
        stage(repo, { "app/a.ts": "export const a = 3;\n" });
        const ran = commitThroughHook(repo, ["-m", subject]);
        expect(ran).toEqual({
          exitCode: 0,
          stdout: "",
          stderr: "",
          moved: true,
        });
      },
    );

    test.each([
      ["git commit -a", ["-a"]],
      ["git commit -- <path>", ["--", "app/a.ts"]],
    ])(
      "judges the paths %s puts in the commit, not the index left behind",
      (_form, extra) => {
        const repo = hookRepository(source);
        writeFileSync(join(repo, "app/a.ts"), "export const a = 4;\n");
        const ran = commitThroughHook(repo, [
          "-m",
          "test(app): cover a",
          ...extra,
        ]);
        expect(ran.exitCode, ran.stderr).not.toBe(0);
        expect(ran.moved).toBe(false);
        expect(ran.stderr).toContain("non-test paths: app/a.ts.");
      },
    );

    test("takes the subject from the first line that is neither blank nor a comment", () => {
      const repo = hookRepository(source);
      stage(repo, { "app/a.ts": "export const a = 5;\n" });
      const message = join(repo, "..", `${source}-message.txt`);
      writeFileSync(
        message,
        "\n# Please enter the commit message.\n\ntest(app): cover a\n\nbody\n",
      );
      const ran = commitThroughHook(repo, ["--cleanup=strip", "-F", message]);
      expect(ran.exitCode, ran.stderr).not.toBe(0);
      expect(ran.stderr).toContain('"test(app): cover a" is labelled `test`');
    });
  },
);

describe("an unreadable commit message file", () => {
  test("the template's commits labels refuses it with its cause and a Repair", () => {
    const repo = hookRepository("template");
    const missing = join(repo, "no-such-message");
    const ran = Bun.spawnSync(
      [
        process.execPath,
        "src/cli.ts",
        "commits",
        "labels",
        "--message-file",
        missing,
        "--json",
      ],
      {
        cwd: repo,
        env: { ...inherited(), ...gitEnv },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      },
    );
    const parsed: unknown = JSON.parse(ran.stdout.toString());
    const result: unknown = Reflect.get(Object(parsed), "result");
    expect(ran.exitCode, ran.stderr.toString()).toBe(3);
    expect(String(Reflect.get(Object(result), "causeCode"))).toBe(
      "DOMAIN_COMMIT_LABELS_STAGED_UNREADABLE",
    );
    const message = String(Reflect.get(Object(parsed), "message"));
    expect(message).toContain(missing);
    expect(message).toContain("Repair: ");
  });

  test("the generated check-commit-labels script refuses it with its cause and a Repair", () => {
    const repo = hookRepository("generated");
    const missing = join(repo, "no-such-message");
    const ran = Bun.spawnSync(
      [
        process.execPath,
        "scripts/check-commit-labels.ts",
        "--message-file",
        missing,
      ],
      {
        cwd: repo,
        env: { ...inherited(), ...gitEnv },
        stdout: "pipe",
        stderr: "pipe",
        timeout: 30_000,
      },
    );
    const stderr = ran.stderr.toString();
    expect(ran.exitCode, stderr).toBe(1);
    expect(stderr).toContain(missing);
    expect(stderr).toContain("Repair: ");
    expect(stderr).not.toContain("    at ");
  });
});

test("the template's commit-msg hook and the generated repository's copy match byte for byte and are executable", () => {
  const [template, generated] = [hookSources.template, hookSources.generated];
  expect([
    readFileSync(join(ROOT, generated), "utf8"),
    statSync(join(ROOT, generated)).mode & 0o111,
  ]).toEqual([
    readFileSync(join(ROOT, template), "utf8"),
    statSync(join(ROOT, template)).mode & 0o111,
  ]);
  expect(statSync(join(ROOT, template)).mode & 0o111).toBe(0o111);
});
