import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

const layouts = [
  { name: "one-package", options: [], testFolder: "." },
  {
    name: "Workspace",
    options: ["--front-door-package", "packages/demo"],
    testFolder: "packages/repository-checks",
  },
] as const;

async function shippedEntryTest(
  layout: (typeof layouts)[number],
  entryFile: string,
): Promise<{ readonly exitCode: number; readonly passed: boolean }> {
  const destination = join(temporaryRoot(), "repo");
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/source",
      ...layout.options,
      "--json",
    ),
    `bootstrap the ${layout.name} repository`,
  );
  requireSuccess(
    await runIn(destination, ["install", "--frozen-lockfile"], {}),
    `install the ${layout.name} repository`,
  );
  const ran = await runIn(
    join(destination, layout.testFolder),
    ["test", "tests/entry-files.test.ts", "-t", entryFile.replace(".", "\\.")],
    {},
  );
  return {
    exitCode: ran.exitCode,
    passed:
      ran.stderr.includes("\n 1 pass\n") && ran.stderr.includes("\n 0 fail\n"),
  };
}

describe("a generated repository's entry files run nothing on import", () => {
  test.each(["cli.ts", "check-commit-labels.ts", "check-gated-paths.ts"])(
    "the shipped entry files test passes for %s in a one-package and a Workspace repository",
    async (entryFile) => {
      const results = [];
      for (const layout of layouts)
        results.push({
          layout: layout.name,
          ...(await shippedEntryTest(layout, entryFile)),
        });
      expect(results).toEqual(
        layouts.map((layout) => ({
          layout: layout.name,
          exitCode: 0,
          passed: true,
        })),
      );
    },
    processWatchdog(6),
  );
});
