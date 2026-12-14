import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();

test(
  "quiet-test-output preload keeps throwing body, throwing afterEach, and done(error) red while silencing a passing sibling",
  async () => {
    const dir = folder("quiet-preload-proof-");
    const preloadModule = join(
      ROOT,
      "tests",
      "support",
      "quiet-test-output.ts",
    );
    const preloadEntry = join(dir, "preload.ts");
    writeFileSync(
      preloadEntry,
      `import { holdTestOutput } from ${JSON.stringify(preloadModule)};\nholdTestOutput();\n`,
    );
    const fixtureFile = join(dir, "failure-shapes.test.ts");
    writeFileSync(
      fixtureFile,
      [
        'import { afterEach, describe, expect, test } from "bun:test";',
        'test("passing sibling stays silent", () => {',
        '  console.log(["quiet", "sibling", "marker"].join("-"));',
        "  expect(1).toBe(1);",
        "});",
        'test("throws in test body", () => {',
        '  throw new Error("planted body failure");',
        "});",
        'describe("afterEach failure suite", () => {',
        "  afterEach(() => {",
        '    throw new Error("planted afterEach failure");',
        "  });",
        '  test("throws in afterEach hook", () => {',
        "    expect(1).toBe(1);",
        "  });",
        "});",
        'test("fails via done callback", (done) => {',
        '  done(new Error("planted done failure"));',
        "});",
        "",
      ].join("\n"),
    );

    const run = await spawnBounded(
      [
        process.execPath,
        "--no-env-file",
        "test",
        "--preload",
        preloadEntry,
        fixtureFile,
      ],
      {
        cwd: dir,
        env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR },
        boundMilliseconds: 20_000,
        outputLimitBytes: 128 * 1024,
      },
    );
    const combined = `${run.stdout}\n${run.stderr}`;
    expect(run.exit, combined).toBe(1);
    expect(combined).toContain("3 fail");
    expect(combined).toContain("1 pass");
    expect(combined).toContain("throws in test body");
    expect(combined).toContain("throws in afterEach hook");
    expect(combined).toContain("fails via done callback");
    expect(combined).toContain("planted done failure");
    expect(combined).not.toContain("quiet-sibling-marker");
  },
  processWatchdog(1),
);
