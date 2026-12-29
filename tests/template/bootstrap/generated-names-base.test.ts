import { expect, test } from "bun:test";
import { join } from "node:path";
import { glossaryBlock } from "../../../scripts/check-standards-block.ts";
import {
  markedBlockOf,
  replaceMarkedBlock,
} from "../../../scripts/marked-block.ts";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  ROOT,
  runIn,
  stageGeneratedRepository,
} from "../../support/bootstrap-cli-fixture.ts";
import { write } from "../../support/fixture-files.ts";
import { git, gitEnv } from "../../support/git-fixture.ts";
import { linkTemplatePackagesAndKernel } from "../../support/kernel-sibling.ts";
import { processWatchdog } from "../../support/process.ts";
import { jsonAt, read } from "../../support/template-owned-fixture.ts";

const temporaryRoot = bootstrapCliFixture();

// Interface: when a repository takes a Template upgrade, its names check knows
// only the words of its earlier names, its own glossary, and the glossary's
// Template words block, the one part of that file the upgrade rewrites.
// This is the revision chat-kit was on when an upgrade was first refused. The
// check reads templateDeclarations as the earlier names while nothing is
// committed, which stands in for that repository without a real upgrade.
const earlierRevision = "0e557412e24d06d5c152170c45803d2324341ac3";

test(
  "a Workspace repository from chat-kit's earlier revision accepts every name the template ships",
  async () => {
    const destination = join(temporaryRoot(), "repo");
    requireSuccess(
      await invoke(
        "--destination",
        destination,
        "--source-packet",
        "https://example.test/source",
        "--front-door-package",
        "packages/demo",
        "--json",
      ),
      "bootstrap a Workspace repository",
    );
    write(
      destination,
      glossaryBlock.file,
      replaceMarkedBlock(
        git(
          ROOT,
          "show",
          `${earlierRevision}:generated-repository/settings/GLOSSARY.md`,
        ),
        glossaryBlock.block,
        markedBlockOf(
          read(destination, glossaryBlock.file),
          glossaryBlock.block,
        ),
      ),
    );
    const earlier: unknown = JSON.parse(
      git(
        ROOT,
        "show",
        `${earlierRevision}:generated-repository/overlay/public-surface.json`,
      ).replaceAll("__FRONT_DOOR_PACKAGE__", "demo"),
    );
    if (typeof earlier !== "object" || earlier === null)
      throw new Error(
        `public-surface.json at ${earlierRevision} is not an object.`,
      );
    const templateDeclarations: unknown = Reflect.get(
      earlier,
      "templateDeclarations",
    );
    expect(templateDeclarations).toContain(
      "packages/test-support/src/test-run.ts#faultResultStoreVariable",
    );
    const surface = jsonAt(destination, "public-surface.json");
    write(
      destination,
      "public-surface.json",
      `${JSON.stringify({ ...surface, templateDeclarations }, null, 2)}\n`,
    );
    linkTemplatePackagesAndKernel(destination);
    stageGeneratedRepository(destination);
    const checked = await runIn(
      destination,
      ["run", "check:names", "--staged"],
      gitEnv,
    );
    expect(
      checked.exitCode,
      `${checked.stderr}Rename each name above in the template with words its earlier names already use. If no such name fits, propose the word for the Template words block in generated-repository/settings/GLOSSARY.md, for the repository owner's decision: a Template upgrade carries no other glossary entry.`,
    ).toBe(0);
  },
  processWatchdog(2),
);
