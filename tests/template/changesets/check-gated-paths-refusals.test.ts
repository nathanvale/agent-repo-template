import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  templateGateFixture,
  writeFileTree,
} from "../../support/changesets-gate-fixture.ts";
import { commitIn, git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const {
  folder,
  createTemplateFixtureRepo,
  resetFixture,
  runTemplateGate,
  checkTemplateGate,
} = templateGateFixture();

describe("changesets gate changeset counts", () => {
  test(
    "a changeset under .changeset/pre counts, and one restored to its base content in the working tree does not",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      resetFixture(repo, baseSha);
      commitIn(repo, "edit gated path and add a pre changeset", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
        ".changeset/pre/example.md": "---\n---\n\n",
      });
      const counted = await checkTemplateGate(repo, "origin/main");
      expect(counted.code, `${counted.stderr}${counted.stdout}`).toBe(0);
      expect(JSON.parse(counted.stdout)).toMatchObject({
        result: { data: { changesets: [".changeset/pre/example.md"] } },
      });

      const { repo: held } = createTemplateFixtureRepo();
      const { sha } = commitIn(held, "a changeset on the base", {
        ".changeset/old.md": "---\n---\n\n",
      });
      git(held, "update-ref", "refs/remotes/origin/main", sha);
      commitIn(held, "edit gated path", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
      });
      writeFileTree(held, { ".changeset/old.md": "---\n---\n\nedited\n" });
      git(held, "add", "--", ".changeset/old.md");
      writeFileTree(held, { ".changeset/old.md": "---\n---\n\n" });
      const restored = await checkTemplateGate(held, "origin/main");
      expect(restored.code, `${restored.stderr}${restored.stdout}`).toBe(3);
      expect(JSON.parse(restored.stdout)).toMatchObject({
        result: { causeCode: "DOMAIN_CHANGESET_MISSING" },
      });
    },
    processWatchdog(3),
  );

  test(
    "a malformed changeset on a branch with no gated edit does not block it",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      resetFixture(repo, baseSha);
      commitIn(repo, "non-gated edit and a malformed changeset", {
        "README.md": "# Updated\n",
        ".changeset/broken.md": "---\nthis: [is not\n---\n",
      });
      const passed = await checkTemplateGate(repo, "origin/main");
      expect(passed.code, `${passed.stderr}${passed.stdout}`).toBe(0);
      expect(passed.stderr).toContain("No gated path changed");
    },
    processWatchdog(2),
  );

  test(
    "the refusal names the malformed file, not a README the reader skips",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      resetFixture(repo, baseSha);
      commitIn(repo, "edit gated path, the README and a malformed changeset", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
        ".changeset/README.md": "# Changed\n",
        ".changeset/broken.md": "---\nthis: [is not\n---\n",
      });
      const malformed = await checkTemplateGate(repo, "origin/main");
      expect(malformed.code, `${malformed.stderr}${malformed.stdout}`).toBe(3);
      expect(malformed.stderr).toContain(
        "The changeset .changeset/broken.md cannot be read",
      );
      expect(malformed.stderr).toContain(
        "Repair: fix the front matter of .changeset/broken.md",
      );
    },
    processWatchdog(2),
  );
});

describe("changesets gate refusals", () => {
  test(
    "a scratch folder that cannot be made is refused with its own Repair",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      resetFixture(repo, baseSha);
      commitIn(repo, "edit gated path and add a changeset", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
        ".changeset/empty-change.md": "---\n---\n\n",
      });
      const refused = await runTemplateGate(repo, ["--base", "origin/main"], {
        TMPDIR: join(repo, "no-such-temporary-folder"),
      });
      expect(refused.code, `${refused.stderr}${refused.stdout}`).toBe(3);
      expect(JSON.parse(refused.stdout)).toMatchObject({
        result: { causeCode: "DOMAIN_CHANGESETS_SCRATCH_FAILED" },
      });
      expect(refused.stderr).toContain("could not make a scratch folder");
      expect(refused.stderr).toContain(
        "Repair: free space in the temporary folder, or point TMPDIR at a writable folder",
      );
    },
    processWatchdog(2),
  );

  test(
    "a root that is not a repository is told to pass a checkout, not to fetch",
    async () => {
      const refused = await runTemplateGate(folder("check-gated-plain-"), []);
      expect(refused.code, `${refused.stderr}${refused.stdout}`).toBe(3);
      expect(JSON.parse(refused.stdout)).toMatchObject({
        result: { causeCode: "DOMAIN_CHANGESETS_GIT_FAILED" },
      });
      expect(refused.stderr).toContain("Repair: pass --root a git checkout");
      expect(refused.stderr).not.toContain("run git fetch");
    },
    processWatchdog(2),
  );
});

describe("changesets gate root copies", () => {
  test(
    "a change to each file Bootstrap copies from the template root is refused with no changeset and passes with one",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      for (const path of [
        "repository-settings.json",
        "mise.toml",
        "mise.lock",
        "CLAUDE.md",
      ]) {
        resetFixture(repo, baseSha);
        commitIn(repo, `edit ${path}`, { [path]: "changed\n" });
        const refused = await checkTemplateGate(repo, "origin/main");
        expect([path, refused.code]).toEqual([path, 3]);
        expect(refused.stderr).toContain(
          `This branch changes 1 gated path(s) (first: ${JSON.stringify(path)}) and adds no changeset. Repair:`,
        );
        commitIn(repo, "add empty changeset", {
          ".changeset/root-copy.md": "---\n---\n\n",
        });
        const passed = await checkTemplateGate(repo, "origin/main");
        expect([path, passed.code]).toEqual([path, 0]);
      }
    },
    processWatchdog(4),
  );
});

describe("changesets gate major changeset Action line", () => {
  test(
    "a major changeset the branch adds with no later Action line is refused with its file and Repair named, and passes once it has one",
    async () => {
      const { repo, baseSha } = createTemplateFixtureRepo();
      resetFixture(repo, baseSha);
      const major = '---\n"bun-typescript-template": major\n---\n\n';
      commitIn(repo, "edit gated path and add a major changeset", {
        "src/shared/recipe.ts": "export const recipe = 2;\n",
        ".changeset/breaking.md": `${major}Action: rename recipe.\n`,
      });
      const refused = await checkTemplateGate(repo, "origin/main");
      expect(refused.code, `${refused.stderr}${refused.stdout}`).toBe(3);
      expect(JSON.parse(refused.stdout)).toMatchObject({
        result: { causeCode: "DOMAIN_CHANGESET_ACTION_MISSING" },
      });
      expect(refused.stderr).toContain(
        "The major changeset .changeset/breaking.md has no line after its first that starts with `Action: `. Repair:",
      );

      writeFileTree(repo, {
        ".changeset/breaking.md": `${major}Renamed the recipe.\r\n\r\nAction: rename recipe to recipes.\r\n`,
      });
      const passed = await checkTemplateGate(repo, "origin/main");
      expect(passed.code, `${passed.stderr}${passed.stdout}`).toBe(0);
    },
    processWatchdog(2),
  );
});
