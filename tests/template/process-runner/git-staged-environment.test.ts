import { afterAll, expect, test } from "bun:test";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { runNamesCheck } from "../../../scripts/check-names.ts";
import { withoutGitLocation } from "../../../src/shared/git-environment.ts";
import {
  gitEnvironment,
  gitHardening,
  gitStagedEnvironment,
  withoutRepositoryLocation,
} from "../../../scripts/git-environment.ts";
import { stagedNewPaths } from "../../../scripts/glossary.ts";
import { stagedTexts } from "../../../scripts/staged-texts.ts";
import { whileGitHangs } from "../../support/hung-git.ts";
import { spawnBounded } from "../../support/process.ts";
import { testFolder } from "../../support/test-folder.ts";

const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

function folder(): string {
  const root = testFolder("git-staged-environment-");
  folders.push(root);
  return root;
}

async function repository(): Promise<string> {
  const root = folder();
  const init = await spawnBounded(["git", "init", "--quiet"], { cwd: root });
  expect(init.exit, init.stderr).toBe(0);
  return root;
}

const baseEnv = { PATH: process.env.PATH };

test("S6 an unset or empty GIT_INDEX_FILE gives the hardened environment with no index and no refusal", async () => {
  const root = await repository();
  for (const env of [baseEnv, { ...baseEnv, GIT_INDEX_FILE: "" }])
    expect(gitStagedEnvironment(root, env)).toEqual({
      kind: "environment",
      env: { ...baseEnv, ...gitHardening },
    });
});

test("S2 negative control: an index inside the git folder with a working git gives that index", async () => {
  const root = await repository();
  const inside = join(root, ".git", "next-index");
  writeFileSync(inside, "");
  expect(
    gitStagedEnvironment(root, { ...baseEnv, GIT_INDEX_FILE: inside }),
  ).toEqual({
    kind: "environment",
    env: { ...baseEnv, ...gitHardening, GIT_INDEX_FILE: realpathSync(inside) },
  });
});

test("S2 a git that hangs past the limit refuses, naming the timeout", async () => {
  const root = await repository();
  const inside = join(root, ".git", "next-index");
  writeFileSync(inside, "");
  const bin = folder();
  const outcome = await whileGitHangs(bin, () =>
    gitStagedEnvironment(
      root,
      {
        PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
        GIT_INDEX_FILE: inside,
      },
      200,
    ),
  );
  expect(outcome).toEqual({
    kind: "refused",
    refusal: `GIT_INDEX_FILE ${JSON.stringify(inside)} cannot be checked: git rev-parse --absolute-git-dir did not exit within 200 ms in ${root}. Repair: find what holds git there (a stale index.lock, a hung hook or a stalled disk), then run the check again.`,
  });
});

test("S3 a folder that is not a repository refuses, naming git's own failure", () => {
  const root = folder();
  const probe = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"], {
    cwd: root,
    env: baseEnv,
    stderr: "pipe",
  });
  expect(probe.exitCode, `${root} sits inside a repository`).not.toBe(0);
  const index = join(root, "index");
  writeFileSync(index, "");
  expect(
    gitStagedEnvironment(root, { ...baseEnv, GIT_INDEX_FILE: index }),
  ).toEqual({
    kind: "refused",
    refusal: `GIT_INDEX_FILE ${JSON.stringify(index)} cannot be checked: git rev-parse --absolute-git-dir exited 128 in ${root} and named no git folder (fatal: not a git repository (or any of the parent directories): .git). Repair: run the check inside the repository whose index GIT_INDEX_FILE names, or unset GIT_INDEX_FILE to check the default index.`,
  });
});

test("S4 an index path that does not exist refuses", async () => {
  const root = await repository();
  const missing = join(root, ".git", "missing-index");
  expect(
    gitStagedEnvironment(root, { ...baseEnv, GIT_INDEX_FILE: missing }),
  ).toEqual({
    kind: "refused",
    refusal: `GIT_INDEX_FILE ${JSON.stringify(missing)} names ${missing}, which does not exist. Repair: point GIT_INDEX_FILE at an index file inside ${realpathSync(join(root, ".git"))}, or unset GIT_INDEX_FILE to check the default index.`,
  });
});

test("S5 an index outside the git folder refuses", async () => {
  const root = await repository();
  const outside = join(root, "outside-index");
  writeFileSync(outside, "");
  const gitFolder = realpathSync(join(root, ".git"));
  expect(
    gitStagedEnvironment(root, { ...baseEnv, GIT_INDEX_FILE: outside }),
  ).toEqual({
    kind: "refused",
    refusal: `GIT_INDEX_FILE ${JSON.stringify(outside)} resolves to ${realpathSync(outside)}, outside the git folder ${gitFolder}. Repair: point GIT_INDEX_FILE at an index file inside ${gitFolder}, or unset GIT_INDEX_FILE to check the default index.`,
  });
});

test("S1 both callers, the names check's git and the staged public surface, refuse with the helper's refusal, and the names check exits 2 so it is not read as a refused name", async () => {
  const root = await repository();
  mkdirSync(join(root, "src"));
  const missing = join(root, ".git", "missing-index");
  const refusal = `GIT_INDEX_FILE ${JSON.stringify(missing)} names ${missing}, which does not exist. Repair: point GIT_INDEX_FILE at an index file inside ${realpathSync(join(root, ".git"))}, or unset GIT_INDEX_FILE to check the default index.`;
  const env = { ...baseEnv, GIT_INDEX_FILE: missing };
  expect(() => stagedNewPaths(root, env)).toThrow(refusal);
  expect(() => stagedTexts(root, () => true, env)).toThrow(refusal);
  const chosen = process.env.GIT_INDEX_FILE;
  process.env.GIT_INDEX_FILE = missing;
  try {
    expect(
      await runNamesCheck(["--staged"], {
        root,
        cwd: root,
        stdin: () => Promise.resolve(""),
      }),
    ).toEqual({
      stderr: `${refusal} (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md)\n`,
      code: 2,
    });
  } finally {
    if (chosen === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = chosen;
  }
});

test("CE.j each stripped environment helper drops the hook variables a calling git sets with the repository location, and keeps every other variable", () => {
  const caller = {
    GIT_DIR: "/caller/.git",
    GIT_WORK_TREE: "/caller",
    GIT_INDEX_FILE: "/caller/.git/index",
    GIT_PREFIX: "nested/",
    GIT_SUPER_PREFIX: "super/",
    GIT_QUARANTINE_PATH: "/caller/.git/objects/incoming",
    PATH: "fixture-tools",
    GIT_AUTHOR_NAME: "Fixture",
  };
  const kept = { PATH: "fixture-tools", GIT_AUTHOR_NAME: "Fixture" };
  expect(withoutRepositoryLocation(caller)).toEqual(kept);
  expect(withoutGitLocation(caller)).toEqual(kept);
  expect(gitEnvironment(caller)).toEqual({ ...kept, ...gitHardening });
});
