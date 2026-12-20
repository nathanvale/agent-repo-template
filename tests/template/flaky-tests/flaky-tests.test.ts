import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ProgramsCapability } from "agent-cli-kernel";
import { detectFlakyTests } from "../../../src/flaky-tests/rerun.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { whileScopeHeld } from "../../support/pending-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { toolEnv } from "../../support/tool-env.ts";
import { parsedPath } from "../../support/parsed-path.ts";

setDefaultTimeout(120_000);

const flakyFile = "recorded-hits/flaky-tests.json";
const cli = join(ROOT, "src", "cli.ts");
const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

type Fixture = { readonly root: string; readonly stateHome: string };

function stableTest(): string {
  return [
    'import { expect, test } from "bun:test";',
    'test("stays green", () => {',
    "  expect(1 + 1).toBe(2);",
    "});",
    "",
  ].join("\n");
}

function alternatingTest(counter: string): string {
  return [
    'import { expect, test } from "bun:test";',
    'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
    'test("alternates", () => {',
    `  const seen = existsSync(${JSON.stringify(counter)}) ? Number(readFileSync(${JSON.stringify(counter)}, "utf8")) : 0;`,
    `  writeFileSync(${JSON.stringify(counter)}, String(seen + 1));`,
    "  expect(seen % 2).toBe(0);",
    "});",
    "",
  ].join("\n");
}

function repositoryFixture(
  tests: Readonly<Record<string, string>>,
  testScript = "bun test tests",
): Fixture {
  const folder = testFolder("flaky-tests-");
  folders.push(folder);
  const root = join(folder, "repository");
  mkdirSync(join(root, "tests"), { recursive: true });
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "fixture-app", scripts: { test: testScript } }),
  );
  for (const [name, text] of Object.entries(tests))
    writeFileSync(join(root, "tests", name), text);
  return { root, stateHome: join(folder, "state") };
}

function alternatingFixture(): Fixture {
  const folder = testFolder("flaky-counter-");
  folders.push(folder);
  return repositoryFixture({
    "stable.test.ts": stableTest(),
    "alternating.test.ts": alternatingTest(join(folder, "counter")),
  });
}

function runCli(
  fixture: Fixture,
  args: readonly string[],
  options: { readonly addAll?: boolean; readonly stateHome?: string } = {},
) {
  const addAll = options.addAll ?? !args.includes("--package");
  const ran = Bun.spawnSync(
    [
      process.execPath,
      cli,
      ...args,
      ...(addAll ? ["--all"] : []),
      "--root",
      fixture.root,
      "--json",
    ],
    {
      env: toolEnv({
        TEMPLATE_STATE_HOME: options.stateHome ?? fixture.stateHome,
      }),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 100_000,
      killSignal: "SIGKILL",
    },
  );
  const body: unknown = JSON.parse(ran.stdout.toString());
  return { exitCode: ran.exitCode, stderr: ran.stderr.toString(), body };
}

function messageOf(body: unknown): string {
  return String(Reflect.get(Object(body), "message"));
}

function flakyFileText(root: string): string {
  return readFileSync(join(root, flakyFile), "utf8");
}

const alternating = {
  package: "fixture-app",
  file: "tests/alternating.test.ts",
  name: "alternates",
};

describe("tests flaky reports tests whose reruns disagree", () => {
  test("lists a flaky test, refuses record without --reason, records with --reason, and passes once recorded", () => {
    const fixture = alternatingFixture();
    const first = runCli(fixture, ["tests", "flaky"]);
    expect(first).toMatchObject({
      exitCode: 3,
      body: {
        result: {
          commandIdentity: "bun-typescript-template.tests.flaky",
          causeCode: "DOMAIN_FLAKY_TESTS_NEW",
          data: {
            newFlaky: [alternating],
            stillFlaky: [],
            healed: [],
            alwaysFailing: [],
            packages: [{ package: "fixture-app", folder: ".", tests: 2 }],
          },
        },
      },
    });
    expect(messageOf(first.body)).toMatch(
      /Repair: for fixture-app tests\/alternating\.test\.ts > alternates, fix the root cause .* bun src\/cli\.ts tests flaky record --all --reason/,
    );
    expect(existsSync(join(fixture.root, flakyFile))).toBe(false);

    const noReason = runCli(fixture, ["tests", "flaky", "record"]);
    expect(noReason).toMatchObject({
      exitCode: 3,
      body: {
        result: {
          causeCode: "DOMAIN_FLAKY_TESTS_REASON_MISSING",
          data: { newFlaky: [alternating] },
        },
      },
    });
    expect(existsSync(join(fixture.root, flakyFile))).toBe(false);

    const recorded = runCli(fixture, [
      "tests",
      "flaky",
      "record",
      "--reason",
      "counter shared across reruns",
    ]);
    expect(recorded).toMatchObject({
      exitCode: 0,
      body: {
        result: {
          commandIdentity: "bun-typescript-template.tests.flaky.record",
          causeCode: "SUCCESS_COMPLETED",
          data: {
            added: ["fixture-app tests/alternating.test.ts > alternates"],
            removed: [],
          },
        },
      },
    });
    expect(flakyFileText(fixture.root)).toBe(
      [
        "{",
        '  "tests": [',
        "    {",
        '      "package": "fixture-app",',
        '      "file": "tests/alternating.test.ts",',
        '      "name": "alternates",',
        '      "reason": "counter shared across reruns"',
        "    }",
        "  ]",
        "}",
        "",
      ].join("\n"),
    );

    expect(runCli(fixture, ["tests", "flaky"])).toMatchObject({
      exitCode: 0,
      body: {
        result: {
          causeCode: "SUCCESS_UNCHANGED",
          data: { newFlaky: [], stillFlaky: [alternating], healed: [] },
        },
      },
    });
  });

  test("passes a stable repository with --all and --package, and refuses missing or unknown scope", () => {
    const fixture = repositoryFixture({ "stable.test.ts": stableTest() });
    expect(runCli(fixture, ["tests", "flaky"])).toMatchObject({
      exitCode: 0,
      body: { result: { causeCode: "SUCCESS_UNCHANGED" } },
    });
    expect(
      runCli(fixture, ["tests", "flaky", "--package", "fixture-app"]),
    ).toMatchObject({
      exitCode: 0,
      body: { result: { causeCode: "SUCCESS_UNCHANGED" } },
    });
    expect(
      runCli(fixture, ["tests", "flaky"], { addAll: false }),
    ).toMatchObject({
      exitCode: 3,
      body: { result: { causeCode: "DOMAIN_FLAKY_TESTS_SCOPE_MISSING" } },
    });
    expect(
      runCli(fixture, ["tests", "flaky", "record"], { addAll: false }),
    ).toMatchObject({
      exitCode: 3,
      body: { result: { causeCode: "DOMAIN_FLAKY_TESTS_SCOPE_MISSING" } },
    });
    expect(
      runCli(fixture, ["tests", "flaky", "--package", "no-such-pkg"]),
    ).toMatchObject({
      exitCode: 3,
      body: { result: { causeCode: "DOMAIN_FLAKY_TESTS_PACKAGE_UNKNOWN" } },
    });
  });

  test("drops a healed entry without --reason and keeps other packages' entries", () => {
    const fixture = repositoryFixture({ "stable.test.ts": stableTest() });
    mkdirSync(join(fixture.root, "recorded-hits"));
    const other = {
      package: "other-app",
      file: "tests/a.test.ts",
      name: "elsewhere",
      reason: "not rerun here",
    };
    const healed = {
      package: "fixture-app",
      file: "tests/stable.test.ts",
      name: "stays green",
      reason: "it used to race",
    };
    writeFileSync(
      join(fixture.root, flakyFile),
      JSON.stringify({ tests: [other, healed] }),
    );
    expect(runCli(fixture, ["tests", "flaky"])).toMatchObject({
      exitCode: 0,
      body: { result: { data: { healed: [healed] } } },
    });
    expect(runCli(fixture, ["tests", "flaky", "record"])).toMatchObject({
      exitCode: 0,
      body: {
        result: {
          causeCode: "SUCCESS_COMPLETED",
          data: {
            added: [],
            removed: ["fixture-app tests/stable.test.ts > stays green"],
          },
        },
      },
    });
    expect(JSON.parse(flakyFileText(fixture.root))).toEqual({ tests: [other] });
  });

  test("refuses a malformed flaky-tests file with its Repair", () => {
    const fixture = repositoryFixture({ "stable.test.ts": stableTest() });
    mkdirSync(join(fixture.root, "recorded-hits"));
    writeFileSync(join(fixture.root, flakyFile), "{not json");
    const ran = runCli(fixture, ["tests", "flaky"]);
    expect(ran).toMatchObject({
      exitCode: 3,
      body: { result: { causeCode: "DOMAIN_FLAKY_TESTS_FILE_UNREADABLE" } },
    });
    expect(messageOf(ran.body)).toContain("Repair:");
  });

  test("refuses a symlink flaky-tests file and never writes through it", () => {
    const fixture = repositoryFixture({ "stable.test.ts": stableTest() });
    const outside = testFolder("flaky-outside-");
    folders.push(outside);
    const victim = join(outside, "victim.json");
    writeFileSync(victim, '{ "tests": [] }\n');
    mkdirSync(join(fixture.root, "recorded-hits"));
    symlinkSync(victim, join(fixture.root, flakyFile));
    const ran = runCli(fixture, ["tests", "flaky", "record"]);
    expect(ran).toMatchObject({
      exitCode: 3,
      body: { result: { causeCode: "DOMAIN_FLAKY_TESTS_FILE_UNREADABLE" } },
    });
    expect(messageOf(ran.body)).toContain("is a symlink");
    expect(readFileSync(victim, "utf8")).toBe('{ "tests": [] }\n');

    rmSync(join(fixture.root, flakyFile));
    symlinkSync(join(outside, "missing.json"), join(fixture.root, flakyFile));
    const dangling = runCli(fixture, ["tests", "flaky"]);
    expect(dangling).toMatchObject({
      exitCode: 3,
      body: { result: { causeCode: "DOMAIN_FLAKY_TESTS_FILE_UNREADABLE" } },
    });
    expect(messageOf(dangling.body)).toContain("is a symlink");
  });

  test("refuses while another record holds the flaky-tests file or state home is unusable", async () => {
    const fixture = repositoryFixture({ "stable.test.ts": stableTest() });
    mkdirSync(join(fixture.root, "recorded-hits"));
    const held = await whileScopeHeld(
      fixture.stateHome,
      "flaky-tests-file",
      join(
        realpathSync(join(fixture.root, "recorded-hits")),
        "flaky-tests.json",
      ),
      () => runCli(fixture, ["tests", "flaky", "record"]),
    );
    expect(held).toMatchObject({
      exitCode: 3,
      body: {
        result: {
          causeCode: "DOMAIN_FLAKY_TESTS_HELD",
          handoff: { owner: "human" },
        },
      },
    });

    expect(
      runCli(fixture, ["tests", "flaky", "record"], {
        stateHome: "relative/state",
      }),
    ).toMatchObject({
      exitCode: 3,
      body: { result: { causeCode: "DOMAIN_STATE_HOME_UNSET" } },
    });

    const badHome = join(fixture.root, "not-a-folder");
    writeFileSync(badHome, "file");
    expect(
      runCli(fixture, ["tests", "flaky", "record"], { stateHome: badHome }),
    ).toMatchObject({
      exitCode: 3,
      body: { result: { causeCode: "DOMAIN_FLAKY_TESTS_UNAVAILABLE" } },
    });
  });

  test("reports a bun test that cannot start as a run failure naming its cause", async () => {
    const fixture = repositoryFixture({ "stable.test.ts": stableTest() });
    const notStarted: Pick<ProgramsCapability, "inspect"> = {
      inspect: () =>
        Promise.resolve({
          kind: "not-started",
          program: "env",
          code: "ENOENT",
          message: "env was not found",
        }),
    };
    const detected = await detectFlakyTests(notStarted, parsedPath, {
      "--root": fixture.root,
      "--all": true,
    });
    expect({
      kind: detected.kind,
      cause:
        detected.kind === "run-failed" &&
        detected.detail.includes(
          "bun test could not run: env could not start (ENOENT): env was not found",
        ),
    }).toEqual({ kind: "run-failed", cause: true });
  });

  test("treats a truncated JUnit report as a run failure, never as no flaky tests", async () => {
    const fixture = repositoryFixture({ "stable.test.ts": stableTest() });
    const truncatedPrograms: Pick<ProgramsCapability, "inspect"> = {
      inspect: async ({ args }) => {
        const outfile = args.find((arg) =>
          arg.startsWith("--reporter-outfile="),
        );
        if (outfile !== undefined)
          writeFileSync(
            outfile.slice("--reporter-outfile=".length),
            '<?xml version="1.0"?><testsuites><testsuite name="a.test.ts"><testcase name="a"',
          );
        return await Promise.resolve({
          kind: "ran",
          exitCode: 0,
          signal: null,
          stdout: "",
          stderr: "",
          outputTruncated: false,
          terminationConfirmed: true,
        });
      },
    };
    const detected = await detectFlakyTests(truncatedPrograms, parsedPath, {
      "--root": fixture.root,
      "--all": true,
    });
    expect(detected.kind).toBe("run-failed");
    if (detected.kind === "run-failed")
      expect(detected.detail).toContain("invalid or truncated JUnit report");
  });

  test("refuses a rerun whose output was truncated or whose termination was not confirmed", async () => {
    const fixture = repositoryFixture({ "stable.test.ts": stableTest() });
    const parseable =
      '<?xml version="1.0"?><testsuites><testsuite name="a.test.ts"><testcase name="a" file="a.test.ts" /></testsuite></testsuites>';
    const stubPrograms = (
      overrides: Partial<{
        readonly outputTruncated: boolean;
        readonly terminationConfirmed: boolean;
      }>,
    ): Pick<ProgramsCapability, "inspect"> => ({
      inspect: async ({ args }) => {
        const outfile = args.find((arg) =>
          arg.startsWith("--reporter-outfile="),
        );
        if (outfile !== undefined)
          writeFileSync(outfile.slice("--reporter-outfile=".length), parseable);
        return await Promise.resolve({
          kind: "ran",
          exitCode: 0,
          signal: null,
          stdout: "",
          stderr: "",
          outputTruncated: overrides.outputTruncated ?? false,
          terminationConfirmed: overrides.terminationConfirmed ?? true,
        });
      },
    });

    const truncated = await detectFlakyTests(
      stubPrograms({ outputTruncated: true }),
      parsedPath,
      { "--root": fixture.root, "--all": true },
    );
    expect(truncated.kind).toBe("run-failed");
    if (truncated.kind === "run-failed")
      expect(truncated.detail).toContain("output was truncated");

    const unconfirmed = await detectFlakyTests(
      stubPrograms({ terminationConfirmed: false }),
      parsedPath,
      { "--root": fixture.root, "--all": true },
    );
    expect(unconfirmed.kind).toBe("run-failed");
    if (unconfirmed.kind === "run-failed")
      expect(unconfirmed.detail).toContain("termination was not confirmed");
  });

  test("nightly workflow runs tests flaky read-only and never gates", () => {
    const workflow = readFileSync(
      join(ROOT, ".github", "workflows", "flaky-tests.yml"),
      "utf8",
    );
    expect(workflow).toContain("schedule:");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("continue-on-error: true");
    expect(workflow).toContain(
      "bun src/cli.ts tests flaky --all --json > flaky-tests-result.json",
    );
  });
});
