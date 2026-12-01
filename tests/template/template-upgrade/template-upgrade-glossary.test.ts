import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade-merge.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const folder = ownedFolders();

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
