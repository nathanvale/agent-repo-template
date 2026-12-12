import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  commit,
  gitOutput,
  gitResult,
  initRepository,
} from "../../support/git-fixture.ts";
import {
  addFault,
  createPlantedFaultFixture,
  timeout,
} from "../../support/planted-fault-fixture.ts";

const repositoryRoot = join(import.meta.dir, "../../..");
const cliEntry = join(repositoryRoot, "src", "cli.ts");
const recordsFolder = "tests/planted-faults/fault-records";

const { folder } = createPlantedFaultFixture();

describe("two-branch merge of fault records", () => {
  test("positive control: two branches appending to single fault-records.json conflict on git merge", () => {
    const root = join(folder("fault-records-merge-control-"), "repo");
    initRepository(root);
    const baseRecord = {
      id: "aaa1111-base",
      patch: "tests/planted-faults/patches/aaa1111-base.patch",
      testFile: "tests/base.test.ts",
      title: "base",
      source: "aaa1111 fix: base",
    };
    commit(root, "base", {
      "tests/planted-faults/fault-records.json": `${JSON.stringify([baseRecord], null, 2)}\n`,
    });

    gitOutput(root, "checkout", "-b", "branch-a");
    commit(root, "add alpha", {
      "tests/planted-faults/fault-records.json": `${JSON.stringify(
        [baseRecord, { ...baseRecord, id: "bbb2222-alpha" }],
        null,
        2,
      )}\n`,
    });

    gitOutput(root, "checkout", "main");
    gitOutput(root, "checkout", "-b", "branch-b");
    commit(root, "add beta", {
      "tests/planted-faults/fault-records.json": `${JSON.stringify(
        [baseRecord, { ...baseRecord, id: "ccc3333-beta" }],
        null,
        2,
      )}\n`,
    });

    gitOutput(root, "checkout", "main");
    const first = gitResult(root, "merge", "--no-edit", "branch-a");
    expect(
      first.exitCode,
      `${first.stderr.toString()}${first.stdout.toString()}`,
    ).toBe(0);
    const second = gitResult(root, "merge", "--no-edit", "branch-b");
    expect(
      second.exitCode,
      `${second.stderr.toString()}${second.stdout.toString()}`,
    ).not.toBe(0);
    expect(`${second.stdout.toString()}${second.stderr.toString()}`).toContain(
      "CONFLICT",
    );
  });

  test(
    "two branches that each run planted-fault add merge into main with no conflict",
    async () => {
      const root = join(folder("fault-records-merge-clean-"), "repo");
      initRepository(root);
      commit(root, "base", {
        "package.json": JSON.stringify({
          name: "fixture",
          private: true,
          scripts: {
            "planted-fault:add": `bun ${cliEntry} planted-fault add --root ${root}`,
          },
        }),
        "src/base.ts": "export const base = 0;\n",
        "src/alpha.ts": "export const alpha = 0;\n",
        "src/beta.ts": "export const beta = 0;\n",
      });
      const baseFix = commit(root, "fix: guard base", {
        "src/base.ts": "export const base = 1;\n",
        "tests/base.test.ts":
          'import { test } from "bun:test";\ntest("base", () => {});\n',
      });
      const baseAdded = await addFault(
        root,
        baseFix,
        "src/base.ts",
        "tests/base.test.ts",
        "base",
      );
      expect(baseAdded.exit).toBe(0);
      gitOutput(root, "add", "--", "tests/planted-faults");
      gitOutput(root, "commit", "--quiet", "-m", "record base fault");

      gitOutput(root, "checkout", "-b", "branch-a");
      const alphaFix = commit(root, "fix: guard alpha", {
        "src/alpha.ts": "export const alpha = 1;\n",
        "tests/alpha.test.ts":
          'import { test } from "bun:test";\ntest("alpha", () => {});\n',
      });
      const alphaAdded = await addFault(
        root,
        alphaFix,
        "src/alpha.ts",
        "tests/alpha.test.ts",
        "alpha",
      );
      expect(alphaAdded.exit).toBe(0);
      expect(
        existsSync(join(root, "tests/planted-faults/fault-records.json")),
      ).toBe(false);
      gitOutput(root, "add", "--", "tests/planted-faults");
      gitOutput(root, "commit", "--quiet", "-m", "record alpha fault");

      gitOutput(root, "checkout", "main");
      gitOutput(root, "checkout", "-b", "branch-b");
      const betaFix = commit(root, "fix: guard beta", {
        "src/beta.ts": "export const beta = 1;\n",
        "tests/beta.test.ts":
          'import { test } from "bun:test";\ntest("beta", () => {});\n',
      });
      const betaAdded = await addFault(
        root,
        betaFix,
        "src/beta.ts",
        "tests/beta.test.ts",
        "beta",
      );
      expect(betaAdded.exit).toBe(0);
      gitOutput(root, "add", "--", "tests/planted-faults");
      gitOutput(root, "commit", "--quiet", "-m", "record beta fault");

      gitOutput(root, "checkout", "main");
      const mergedA = gitResult(root, "merge", "--no-edit", "branch-a");
      expect(
        mergedA.exitCode,
        `${mergedA.stderr.toString()}${mergedA.stdout.toString()}`,
      ).toBe(0);
      const merged = gitResult(root, "merge", "--no-edit", "branch-b");
      expect(
        merged.exitCode,
        `${merged.stderr.toString()}${merged.stdout.toString()}`,
      ).toBe(0);

      const expectedIds = [
        `${baseFix}-base`,
        `${alphaFix}-alpha`,
        `${betaFix}-beta`,
      ].toSorted();
      const filesOnDisk = readdirSync(join(root, recordsFolder)).toSorted();
      expect(filesOnDisk).toEqual(expectedIds.map((id) => `${id}.json`));
    },
    timeout,
  );
});
