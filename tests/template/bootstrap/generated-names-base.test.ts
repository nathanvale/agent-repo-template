import { expect, test } from "bun:test";
import { join } from "node:path";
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
import { jsonAt } from "../../support/template-owned-fixture.ts";

const temporaryRoot = bootstrapCliFixture();

// Interface: a Template upgrade leaves a repository's templateDeclarations as
// they were, so its names check knows only the words in the names it already
// has. This is the revision chat-kit was on when an upgrade was first refused.
const earlierRevision = "0e557412e24d06d5c152170c45803d2324341ac3";

test(
  "a Workspace repository from an earlier revision accepts every name the template ships",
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
      `${checked.stderr}Rename each name above in the template with words its earlier names already use: a repository that takes a Template upgrade refuses any other word.`,
    ).toBe(0);
  },
  processWatchdog(2),
);
