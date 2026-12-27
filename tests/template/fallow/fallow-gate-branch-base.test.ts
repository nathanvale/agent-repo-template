import { describe, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  type Finished,
  planGate,
  runFallowGate,
} from "../../../generated-repository/scripts/check-fallow-gate.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commitIn, git, initRepository } from "../../support/git-fixture.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();
const cleanTest = `import { expect, test } from "bun:test";
import { one } from "./index.ts";
test("one", () => {
  expect(one).toBe(1);
});
test("two", () => {
  expect(one + 1).toBe(2);
});
`;
const skip = ["test", "skip"].join(".");
const skippedTest = cleanTest.replace('test("two"', `${skip}("two"`);

function fixture(withRemote = false): string {
  const root = folder("fallow-gate-base-");
  initRepository(root);
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  commitIn(root, "base", {
    ".gitignore": "node_modules\n.fallow/\n",
    "package.json": `${JSON.stringify({ name: "fixture", private: true, type: "module", main: "src/index.ts" })}\n`,
    ".fallowrc.json": `${JSON.stringify({ rules: { "weakened-tests": "error", "added-suppression": "error" }, audit: { gate: "all" } })}\n`,
    "src/index.ts": "export const one = 1;\n",
    "src/index.test.ts": cleanTest,
  });
  if (withRemote) git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

function cleanEnv(): Record<string, string | undefined> {
  const env = { ...process.env };
  delete env.TEMPLATE_UPGRADE_FALLOW_IGNORE_PATTERNS;
  delete env.BASE;
  delete env.BRANCH_GATES;
  return env;
}

async function run(
  root: string,
  env: Readonly<Record<string, string | undefined>> = cleanEnv(),
): Promise<{ done: Finished; said: string[] }> {
  const said: string[] = [];
  const done = await runFallowGate([], root, (line) => said.push(line), env);
  return { done, said };
}

const output = (done: Finished) => `${done.stderr}${done.stdout}`;

describe("Fallow gate branch base resolution", () => {
  test("honours explicit BASE when origin/main is absent and catches committed weakened tests", async () => {
    const root = fixture();
    commitIn(root, "middle", { "notes.txt": "middle\n" });
    const middle = git(root, "rev-parse", "HEAD");
    commitIn(root, "skip a test", { "src/index.test.ts": skippedTest });
    const env = { ...cleanEnv(), BASE: middle };
    expect(planGate(root, "HEAD", env)).toEqual({ base: middle, notice: null });
    const { done, said } = await run(root, env);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
    expect(said).toEqual([]);
  });

  test("refuses an explicit BASE that does not resolve to a commit", async () => {
    const root = fixture();
    const { done } = await run(root, { ...cleanEnv(), BASE: "no-such-commit" });
    expect(done.code, output(done)).toBe(2);
    expect(done.stderr).toContain("no-such-commit");
    expect(done.stderr).toContain("Repair:");
  });

  test("uses local main merge base on a feature branch when origin/main is absent", async () => {
    const root = fixture();
    const mainSha = git(root, "rev-parse", "HEAD");
    git(root, "switch", "--quiet", "-c", "feature");
    commitIn(root, "skip a test on feature", {
      "src/index.test.ts": skippedTest,
    });
    const env = cleanEnv();
    expect(planGate(root, "HEAD", env)).toEqual({
      base: mainSha,
      notice: null,
    });
    const { done, said } = await run(root, env);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
    expect(said).toEqual([]);
  });

  test("uses the first commit on main when origin/main is absent and there are multiple commits", async () => {
    const root = fixture();
    const first = git(root, "rev-parse", "HEAD");
    commitIn(root, "skip a test on main", { "src/index.test.ts": skippedTest });
    const env = cleanEnv();
    expect(planGate(root, "HEAD", env)).toEqual({ base: first, notice: null });
    const { done, said } = await run(root, env);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
    expect(said).toEqual([]);
  });

  test("uses the first commit on a master branch when origin/main and local main are absent", async () => {
    const root = fixture();
    const first = git(root, "rev-parse", "HEAD");
    git(root, "branch", "-m", "main", "master");
    commitIn(root, "skip a test on master", {
      "src/index.test.ts": skippedTest,
    });
    const env = cleanEnv();
    expect(planGate(root, "HEAD", env)).toEqual({ base: first, notice: null });
    const { done, said } = await run(root, env);
    expect(done.code, output(done)).toBe(1);
    expect(done.stdout).toContain("weakened-tests");
    expect(said).toEqual([]);
  });

  test("refuses with BASE=<commit> repair on main with multiple root commits and no origin/main", async () => {
    const root = fixture();
    git(root, "switch", "--quiet", "--orphan", "other-root");
    commitIn(root, "second root", { "other.txt": "other\n" });
    git(root, "switch", "--quiet", "main");
    git(
      root,
      "merge",
      "--quiet",
      "--allow-unrelated-histories",
      "other-root",
      "-m",
      "merge roots",
    );
    const { done } = await run(root);
    expect(done.code, output(done)).toBe(2);
    expect(done.stderr).toContain("BASE=<commit>");
    expect(done.stderr).toContain("Repair:");
  });
});
