import {
  ROOT,
  runIn,
  requireSuccess,
} from "../../support/bootstrap-cli-fixture.ts";
import { commitIn, git, gitOutput } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  templateUpgradeEnv,
  invokeTemplateUpgradeMain,
} from "../../support/template-upgrade-fixture.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade-merge.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const captureStream = streamWrites();

test.each([true, false])(
  "upgrade adds absent starter glossaries and preserves present owner glossaries: %s",
  async (present) => {
    const oldTree = folder("glossary-old-");
    const newTree = folder("glossary-new-");
    const repository = folder("glossary-repository-");
    const owner = "# Owner glossary\n\n**Domain**:\nOwner's word.\n";
    for (const file of ["GLOSSARY.md", "GLOSSARY-MAP.md"]) {
      write(newTree, file, "# Starter glossary\n");
      if (present) write(repository, file, owner);
    }
    const rows = await mergeTemplateUpgradeTrees(oldTree, newTree, repository);
    expect(rows.some(({ outcome }) => outcome.startsWith("conflict"))).toBe(
      false,
    );
    for (const file of ["GLOSSARY.md", "GLOSSARY-MAP.md"])
      expect(readFileSync(join(repository, file), "utf8")).toBe(
        present ? owner : "# Starter glossary\n",
      );
  },
);

test.each([true, false])(
  "upgrade apply checks a repository with pre-existing names and keeps its glossary: %s",
  async (present) => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "glossary-repo",
    );
    const owner = "# Owner glossary\n\n**Domain**:\nOwner's word.\n";
    const map = "# Glossary map\n\n[Owner](GLOSSARY.md)\n";
    commitIn(repository, "owner names before upgrade", {
      "src/zorb.ts": "export const zorb = 1;\n",
      "src/commands.ts":
        readFileSync(join(repository, "src/commands.ts"), "utf8") +
        '\nimport { zorb } from "./zorb.ts";\nvoid zorb;\n',
      ...(present ? { "GLOSSARY.md": owner, "GLOSSARY-MAP.md": map } : {}),
    });
    const repositoryHead = git(repository, "rev-parse", "HEAD");
    const env = {
      ...templateUpgradeEnv(),
      BUN_INSTALL_CACHE_DIR: folder("glossary-install-"),
    };
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const applied = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["apply", "--repository", repository, "--to", targetCommit, "--json"],
      { templateRoot: templateClone, env },
    );
    if (applied.exitCode !== 0)
      throw new Error(
        (
          JSON.parse(applied.stdout || applied.stderr) as {
            checkCommandOutput?: string;
          }
        ).checkCommandOutput ??
          (applied.stdout || applied.stderr),
      );
    expect({
      exit: applied.exitCode,
      output: applied.stdout,
      error: applied.stderr,
    }).toMatchObject({ exit: 0 });
    const result = JSON.parse(applied.stdout) as { branch: string };
    git(repository, "checkout", "--quiet", result.branch);
    requireSuccess(
      await runIn(
        repository,
        ["run", "check:names", "--against", repositoryHead],
        env,
      ),
      "upgrade names check admits existing names",
    );
    expect(gitOutput(repository, "show", `${result.branch}:GLOSSARY.md`)).toBe(
      present
        ? owner
        : readFileSync(
            join(ROOT, "generated-repository/settings/GLOSSARY.md"),
            "utf8",
          ),
    );
    expect(
      gitOutput(repository, "show", `${result.branch}:GLOSSARY-MAP.md`),
    ).toBe(
      present
        ? map
        : readFileSync(
            join(ROOT, "generated-repository/settings/GLOSSARY-MAP.md"),
            "utf8",
          ),
    );
  },
  processWatchdog(6),
);
