import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  runCommand,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { processWatchdog, runOutput } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

test(
  "a fresh bootstrapped repository emits zero matched 0 files Fallow warnings and documents src/ versus Workspace packages/ in AGENTS.md",
  async () => {
    const destination = join(temporaryRoot(), "empty-zones-and-layout");
    requireSuccess(
      await invoke(
        "--destination",
        destination,
        "--source-packet",
        "https://example.com/specs/empty-zones-and-layout",
      ),
      "bootstrap one-package repository",
    );

    const agentsText = await readFile(join(destination, "AGENTS.md"), "utf8");
    expect(agentsText).toContain(
      "Single-package repositories keep source under src/ only; use a Workspace repository under packages/ when a repository ships multiple deliverables.",
    );

    requireSuccess(
      await runIn(destination, ["install", "--frozen-lockfile"], {}, 60_000),
      "bun install in bootstrapped repository",
    );

    const fallowCheck = await runIn(
      destination,
      ["run", "quality:fallow:check"],
      {},
    );
    expect(fallowCheck.exitCode, runOutput(fallowCheck)).toBe(0);
    expect(fallowCheck.stdout).not.toContain("matched 0 files");
    expect(fallowCheck.stderr).not.toContain("matched 0 files");

    const quietFallow = await runCommand(destination, [
      "node_modules/.bin/fallow",
      "--format",
      "json",
      "--quiet",
      "--fail-on-issues",
      "--baseline-mode",
      "identity",
      "--baseline",
      "recorded-hits/fallow-dead-code.json",
      "--dupes-baseline",
      "recorded-hits/fallow-duplicates.json",
      "--health-baseline",
      "recorded-hits/fallow-health.json",
    ]);
    expect(quietFallow.exitCode, runOutput(quietFallow)).toBe(0);
    expect(quietFallow.stdout).not.toContain("matched 0 files");
    expect(quietFallow.stderr).not.toContain("matched 0 files");

    const noisyFallow = await runCommand(destination, [
      "node_modules/.bin/fallow",
      "--format",
      "json",
      "--fail-on-issues",
      "--baseline-mode",
      "identity",
      "--baseline",
      "recorded-hits/fallow-dead-code.json",
      "--dupes-baseline",
      "recorded-hits/fallow-duplicates.json",
      "--health-baseline",
      "recorded-hits/fallow-health.json",
    ]);
    expect(noisyFallow.exitCode, runOutput(noisyFallow)).toBe(0);
    expect(noisyFallow.stderr).toContain("matched 0 files");
  },
  processWatchdog(12),
);

test("a Workspace bootstrapped repository documents src/ versus Workspace packages/ in AGENTS.md", async () => {
  const destination = join(temporaryRoot(), "workspace-layout-note");
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.com/specs/workspace-layout-note",
      "--front-door-package",
      "packages/example-cli",
    ),
    "bootstrap workspace repository",
  );

  const agentsText = await readFile(join(destination, "AGENTS.md"), "utf8");
  expect(agentsText).toContain(
    "Single-package repositories keep source under src/ only; this Workspace repository keeps deliverables under packages/.",
  );
});
