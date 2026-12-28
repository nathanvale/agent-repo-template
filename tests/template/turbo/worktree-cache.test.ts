import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  addScript,
  commitEverything,
  linkInstalledPackages,
  rewriteJson,
  summarizedRun,
  templateCopy,
  type RepositoryCopy,
} from "../../support/turbo-fixture.ts";

const zeroSetting = /^0+(?:\.0+)?\s*[a-z]*$/i;
const build = ["build"];

function evictionProblems(config: unknown): string[] {
  const setting = (key: string): unknown =>
    typeof config === "object" && config !== null
      ? Object.getOwnPropertyDescriptor(config, key)?.value
      : undefined;
  const problems: string[] = [];
  for (const key of ["cacheMaxAge", "cacheMaxSize"]) {
    const value = setting(key);
    if (typeof value !== "string" || zeroSetting.test(value.trim()))
      problems.push(
        `turbo.json ${key} is ${JSON.stringify(value)}. Repair: set a nonzero ${key} so old cache entries are evicted at the start of each run.`,
      );
  }
  if (setting("cacheDir") !== undefined)
    problems.push(
      "turbo.json sets cacheDir. Repair: remove it, so every git worktree shares the main worktree's cache.",
    );
  return problems;
}

test.each(["turbo.json", "generated-repository/settings/turbo.json"])(
  "%s sets nonzero cacheMaxAge and cacheMaxSize and no cacheDir",
  (file) => {
    expect(
      evictionProblems(JSON.parse(readFileSync(join(ROOT, file), "utf8"))),
    ).toEqual([]);
  },
);

test("a zero or missing eviction setting, or a cacheDir, fails the config check", () => {
  expect(
    [
      { cacheMaxAge: "0", cacheMaxSize: "5GB" },
      { cacheMaxSize: "5GB" },
      { cacheMaxAge: "14d", cacheMaxSize: "0MB" },
      { cacheMaxAge: "14d" },
      { cacheMaxAge: "14d", cacheMaxSize: "5GB", cacheDir: ".turbo/cache" },
    ].map((config) => evictionProblems(config).length),
  ).toEqual([1, 1, 1, 1, 1]);
});

describe("a build cached in one git worktree", () => {
  let copy: RepositoryCopy;
  let second: string;
  beforeAll(() => {
    copy = templateCopy("worktree-cache-");
    addScript(copy.root, "build", "mkdir -p dist && echo built > dist/out.txt");
    git(copy.root, "add", "--", "package.json");
    git(copy.root, "commit", "--quiet", "--no-verify", "-m", "a build");
    second = join(copy.folder, "second-worktree");
    git(copy.root, "worktree", "add", "--quiet", "--detach", second, "HEAD");
    linkInstalledPackages(second);
  }, processWatchdog(1));
  afterAll(() => rmSync(copy.folder, { recursive: true, force: true }));

  function secondWorktreeBuild(commit: string): readonly [string, string] {
    git(copy.root, "checkout", "--quiet", "--detach", commit);
    git(second, "checkout", "--quiet", "--detach", commit);
    const first = summarizedRun(copy.root, build).tasks.get("build");
    const other = summarizedRun(second, build).tasks.get("build");
    return [
      `${other?.cacheStatus}`,
      first?.hash === other?.hash ? "same hash" : "different hash",
    ];
  }

  test(
    "is a cache hit in a second worktree at a different path",
    () => {
      expect(secondWorktreeBuild(git(copy.root, "rev-parse", "HEAD"))).toEqual([
        "HIT",
        "same hash",
      ]);
    },
    processWatchdog(2),
  );

  test(
    "misses in the second worktree when turbo.json sets a relative cacheDir",
    () => {
      git(copy.root, "checkout", "--quiet", "main");
      rewriteJson(copy.root, "turbo.json", (config) => ({
        ...config,
        cacheDir: ".turbo/cache",
      }));
      const ownCache = commitEverything(copy.root, "relative cacheDir");
      expect(secondWorktreeBuild(ownCache)).toEqual(["MISS", "same hash"]);
    },
    processWatchdog(2),
  );
});
