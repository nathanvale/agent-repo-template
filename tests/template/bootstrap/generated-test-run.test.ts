import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  bootstrapCliFixture,
  stageGeneratedRepository,
  invokeIn,
  requireSuccess,
  ROOT,
  runCommand,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { gitEnv, inherited } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  testRunFolderVariable,
  testRunProcessVariable,
} from "../../../scripts/test-run.ts";

const temporaryRoot = bootstrapCliFixture();

async function generated(): Promise<string> {
  const destination = join(temporaryRoot(), "test-run-bootstrap");
  requireSuccess(
    await invokeIn(ROOT, { ...inherited(), ...gitEnv }, [
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/spec",
      "--json",
    ]),
    "bootstrap test run specimen",
  );
  stageGeneratedRepository(destination);
  requireSuccess(
    await runIn(destination, ["install", "--frozen-lockfile"], {}),
    "install test run specimen",
  );
  return destination;
}

function checkOutsideTestRun(destination: string, ci?: "true") {
  return runCommand(
    destination,
    [
      process.execPath,
      "x",
      "turbo",
      "run",
      "build",
      "test",
      "--output-logs=errors-only",
    ],
    {
      ...process.env,
      TMPDIR: temporaryRoot(),
      CI: ci,
      npm_lifecycle_event: undefined,
      [testRunFolderVariable]: undefined,
      [testRunProcessVariable]: undefined,
    },
  );
}

async function edited(
  path: string,
  edit: (text: string) => string,
  run: () => Promise<void>,
): Promise<void> {
  const original = await readFile(path, "utf8");
  const changed = edit(original);
  if (changed === original)
    throw new Error(`The edit changed nothing in ${path}.`);
  await writeFile(path, changed);
  try {
    await run();
  } finally {
    await writeFile(path, original);
  }
}

test(
  "a generated repository runs its tests through the test run, and the Turborepo test task of bun run check fails when the test script drops it under CI or bunfig.toml drops it",
  async () => {
    const destination = await generated();
    const passed = await runIn(destination, ["run", "test"], { CI: "" });
    expect(passed.exitCode, `${passed.stderr}${passed.stdout}`).toBe(0);
    expect(passed.stderr).not.toContain("Tests left");
    expect(`${passed.stdout}${passed.stderr}`).not.toContain("(pass)");
    const lcovPath = join(destination, ".coverage", "lcov.info");
    expect(existsSync(lcovPath)).toBe(true);
    expect(existsSync(join(destination, ".test-results", "junit.xml"))).toBe(
      false,
    );

    const firstTurbo = await checkOutsideTestRun(destination);
    expect(
      firstTurbo.exitCode,
      `${firstTurbo.stderr}${firstTurbo.stdout}`,
    ).toBe(0);
    const lcov = readFileSync(lcovPath, "utf8");
    rmSync(join(destination, ".coverage"), { recursive: true, force: true });
    expect(existsSync(lcovPath)).toBe(false);
    const cachedTurbo = await checkOutsideTestRun(destination);
    expect(
      cachedTurbo.exitCode,
      `${cachedTurbo.stderr}${cachedTurbo.stdout}`,
    ).toBe(0);
    expect(existsSync(lcovPath)).toBe(true);
    expect(readFileSync(lcovPath, "utf8")).toBe(lcov);

    const quickPassed = await runIn(destination, ["run", "test:quick"], {
      CI: "",
    });
    expect(
      quickPassed.exitCode,
      `${quickPassed.stderr}${quickPassed.stdout}`,
    ).toBe(0);

    const planted = join(destination, "tests", "planted-ac08.test.ts");
    await writeFile(
      planted,
      [
        'import { expect, test } from "bun:test";',
        'test("planted passing log", () => {',
        '  console.log(["generated-passing", "log-line"].join("-"));',
        "  expect(1).toBe(1);",
        "});",
        "for (let index = 1; index <= 5; index += 1) {",
        "  test(`planted failing ${index}`, () => {",
        '    console.log(["generated-failing", index, "log-line"].join("-"));',
        "    expect(index).toBe(0);",
        "  });",
        "}",
        "",
      ].join("\n"),
    );
    try {
      const ciRun = await runIn(destination, ["run", "test", planted], {
        CI: "true",
      });
      const ciOutput = `${ciRun.stdout}${ciRun.stderr}`;
      expect(ciRun.exitCode, `${ciRun.stderr}${ciRun.stdout}`).toBe(1);
      expect(ciOutput).not.toContain("generated-passing-log-line");
      expect(ciOutput).not.toContain("(pass)");
      expect(ciOutput).toContain("generated-failing-1-log-line");
      expect(ciOutput).toContain("(fail) planted failing 1");
      expect(
        readFileSync(join(destination, ".test-results", "junit.xml"), "utf8"),
      ).toContain('name="planted failing 1"');

      const quickFailed = await runIn(
        destination,
        ["run", "test:quick", planted],
        { CI: "" },
      );
      const quickOutput = `${quickFailed.stdout}${quickFailed.stderr}`;
      expect(
        quickFailed.exitCode,
        `${quickFailed.stderr}${quickFailed.stdout}`,
      ).toBe(1);
      expect(quickOutput).toContain("Bailed out after 3 failures");
      expect(quickOutput).not.toContain("generated-failing-4-log-line");
    } finally {
      rmSync(planted, { force: true });
      rmSync(join(destination, ".test-results"), {
        recursive: true,
        force: true,
      });
    }

    await edited(
      join(destination, "package.json"),
      (text) =>
        text.replace('"test": "bun scripts/test-run.ts"', '"test": "bun test"'),
      async () => {
        const check = await checkOutsideTestRun(destination, "true");
        expect(check.exitCode, `${check.stderr}${check.stdout}`).not.toBe(0);
        expect(`${check.stdout}${check.stderr}`).toContain(
          "error: bun test started without scripts/test-run.ts in a package script under CI",
        );
      },
    );

    await edited(
      join(destination, "bunfig.toml"),
      (text) =>
        text.replace('preload = ["./tests/support/test-run-folder.ts"]\n', ""),
      async () => {
        const check = await checkOutsideTestRun(destination);
        expect(check.exitCode, `${check.stderr}${check.stdout}`).not.toBe(0);
        expect(`${check.stdout}${check.stderr}`).toContain(
          "bun test did not load tests/support/test-run-folder.ts",
        );
      },
    );
  },
  processWatchdog(12),
);
