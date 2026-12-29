import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isInProcessScopePath } from "../../../generated-repository/scripts/in-process-functions-report.ts";
import { isTemplateSource } from "../../../generated-repository/scripts/template-files.ts";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  ROOT,
} from "../../support/bootstrap-cli-fixture.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { jsonAt, ownedPathsOf } from "../../support/template-owned-fixture.ts";

const temporaryRoot = bootstrapCliFixture();

// Interface: a Workspace repository's own tests run these two, so its check
// goes on judging them.
const runByTheRepository = [
  "packages/test-support/src/index.ts",
  "packages/test-support/src/repository-root.ts",
];

test.each([
  ["one-package", [], []],
  ["Workspace", ["--front-door-package", "packages/demo"], runByTheRepository],
] as const)(
  "the template judges every source file a %s repository's in-process check can leave to it",
  async (layout, options, judgedThere) => {
    const destination = join(temporaryRoot(), "repo");
    requireSuccess(
      await invoke(
        "--destination",
        destination,
        "--source-packet",
        "https://example.test/source",
        ...options,
        "--json",
      ),
      "bootstrap",
    );
    const templateFiles = new Map(
      git(ROOT, "ls-files", "--cached", "--others", "--exclude-standard")
        .split("\n")
        .filter((path) => /\.[cm]?[jt]sx?$/.test(path))
        .map((path) => [path, readFileSync(join(ROOT, path), "utf8")]),
    );
    const sources = Object.keys(
      ownedPathsOf(jsonAt(destination, "public-surface.json")),
    ).filter(isInProcessScopePath);
    expect(sources).toContain("scripts/check-names.ts");
    expect(
      sources.filter(
        (path) =>
          !isTemplateSource({
            path,
            content: readFileSync(join(destination, path), "utf8"),
            workspace: layout === "Workspace",
            templateFiles,
          }),
      ),
      "Repair: put each file above under a scope root of docs/in-process-functions.md, or name it in generated-repository/scripts/template-files.ts beside a test that runs it or holds it to a judged file. If the template ships it from a new folder, add that folder to shippedFrom there.",
    ).toEqual([...judgedThere]);
  },
  processWatchdog(1),
);
