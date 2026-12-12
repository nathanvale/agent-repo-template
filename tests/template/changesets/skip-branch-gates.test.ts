import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
const notice = (base: string) =>
  `Notice: bun run check skipped the branch gates (changesets, recorded health sizes, names against the base, commit labels and template-owned paths) because the base ${JSON.stringify(base)} is missing. To run them, push main with git push -u origin main, or pass BASE=<commit>; bun run check:pr runs them and refuses without a base.\n`;

function withScripts(root: string): string {
  for (const [into, from] of [
    [
      "scripts/skip-branch-gates.ts",
      "generated-repository/scripts/skip-branch-gates.ts",
    ],
    ["scripts/git-environment.ts", "scripts/git-environment.ts"],
  ] as const)
    write(root, into, readFileSync(join(ROOT, from), "utf8"));
  return root;
}

function repository(withBase: boolean): string {
  const repo = join(folder("skip-branch-gates-"), "repo");
  initRepository(repo);
  const { sha } = commitIn(repo, "base", { "README.md": "base\n" });
  if (withBase) git(repo, "update-ref", "refs/remotes/origin/main", sha);
  return withScripts(repo);
}

function skip(root: string, extra: Readonly<Record<string, string>> = {}) {
  return spawnBounded([process.execPath, "scripts/skip-branch-gates.ts"], {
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
  });
}

test(
  "a repository with no base skips the branch gates with a notice naming each skipped gate",
  async () => {
    expect(await skip(repository(false))).toEqual({
      exit: 0,
      stdout: "",
      stderr: notice("origin/main"),
    });
  },
  processWatchdog(1),
);

test(
  "a repository whose base exists runs the branch gates",
  async () => {
    expect(await skip(repository(true))).toEqual({
      exit: 1,
      stdout: "",
      stderr: "",
    });
  },
  processWatchdog(1),
);

test(
  "an explicit BASE that exists runs the branch gates even with no origin/main",
  async () => {
    const repo = repository(false);
    const head = git(repo, "rev-parse", "HEAD");
    expect((await skip(repo, { BASE: head })).exit).toBe(1);
  },
  processWatchdog(1),
);

test(
  "an explicit BASE that is missing is named in the notice",
  async () => {
    expect((await skip(repository(true), { BASE: "gone" })).stderr).toBe(
      notice("gone"),
    );
  },
  processWatchdog(1),
);

test(
  "BRANCH_GATES=required runs the branch gates when the base is missing, so they refuse",
  async () => {
    expect(await skip(repository(false), { BRANCH_GATES: "required" })).toEqual(
      { exit: 1, stdout: "", stderr: "" },
    );
  },
  processWatchdog(1),
);

test(
  "a folder that is not a git repository runs the branch gates, so their own refusal names the cause",
  async () => {
    const plain = withScripts(folder("skip-branch-gates-plain-"));
    expect((await skip(plain)).exit).toBe(1);
  },
  processWatchdog(1),
);

test("the generated check runs the branch gates after the static checks and before build and test, and check:pr requires them", () => {
  const { scripts } = parsePackage(
    readFileSync(
      join(ROOT, "generated-repository/settings/package.json"),
      "utf8",
    ),
  );
  expect(scripts.check).toBe(
    "bun run check:static && ( bun run --silent check:skip-branch-gates || bun run check:branch ) && turbo run build test --output-logs=errors-only",
  );
  expect(scripts["check:pr"]).toBe("BRANCH_GATES=required bun run check");
  expect(scripts["check:skip-branch-gates"]).toBe(
    "bun scripts/skip-branch-gates.ts",
  );
});
