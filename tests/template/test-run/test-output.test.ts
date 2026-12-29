import { expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { initRepository } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  commitEverything,
  linkInstalledPackages,
  summarizedRun,
} from "../../support/turbo-fixture.ts";

const folder = ownedFolders();
const preload = join(ROOT, "tests", "support", "test-run-folder.ts");
const testRunScript = join(ROOT, "scripts", "test-run.ts");
const childTimeout = { timeout: 60_000, killSignal: "SIGKILL" } as const;

const fixtureTests = `import { afterEach, describe, expect, test } from "bun:test";
test("passing test that logs", () => {
  console.log(["passing", "test-log-line"].join("-"));
  expect(1).toBe(1);
});
test.each([[1], [2]])("table row %p", (row) => {
  console.info(["table-row-log-line", row].join("-"));
  expect(row).toBe(1);
});
test.each([[() => "row value"]])("table row holding a function", (handler) => {
  expect(handler()).toBe("row value");
});
let markPassingStarted = () => {};
const passingStarted = new Promise<void>((resolve) => {
  markPassingStarted = resolve;
});
let markFailingLogged = () => {};
const failingLogged = new Promise<void>((resolve) => {
  markFailingLogged = resolve;
});
test.concurrent("concurrent failing test that logs", async () => {
  await passingStarted;
  console.log(["concurrent", "failing", "log-line"].join("-"));
  markFailingLogged();
  expect(1).toBe(2);
});
test.concurrent("concurrent passing test that logs", async () => {
  console.log(["concurrent", "passing", "log-line"].join("-"));
  markPassingStarted();
  await failingLogged;
});
test.concurrent(
  "concurrent test that times out",
  async () => {
    console.log(["concurrent", "timeout", "log-line"].join("-"));
    await new Promise<never>(() => {});
  },
  50,
);
describe("a failing afterEach hook", () => {
  afterEach(() => {
    throw new Error("planted afterEach failure");
  });
  test("body passes, then its afterEach hook fails", () => {
    console.log(["after-each", "failure", "log-line"].join("-"));
  });
});
describe("an afterEach hook that fails only after a failing body", () => {
  let failNextHook = false;
  afterEach(() => {
    if (failNextHook) throw new Error("planted afterEach failure after a failing body");
  });
  test.concurrent("earlier passing body that logs", () => {
    console.log(["earlier", "passing", "log-line"].join("-"));
  });
  test.concurrent("second earlier passing body that logs", () => {
    console.log(["earlier", "passing", "log-line"].join("-"));
  });
  test("failing body, then failing afterEach", () => {
    failNextHook = true;
    console.log(["failing-body", "then-hook", "log-line"].join("-"));
    expect(1).toBe(2);
  });
});
describe("a callback afterEach hook that fails", () => {
  afterEach((done) => {
    done(new Error("planted callback afterEach failure"));
  });
  test("body passes, then its callback afterEach fails", () => {
    console.log(["callback-hook", "failure", "log-line"].join("-"));
  });
});
describe("concurrent bodies whose first afterEach fails", () => {
  let hookCalls = 0;
  afterEach(() => {
    hookCalls += 1;
    if (hookCalls === 1) throw new Error("planted first afterEach failure");
  });
  let markLaterPassed = () => {};
  const laterPassed = new Promise<void>((resolve) => {
    markLaterPassed = resolve;
  });
  test.concurrent("concurrent body that finishes last", async () => {
    await laterPassed;
    console.log(["concurrent-last", "passing", "log-line"].join("-"));
  });
  test.concurrent("concurrent body that finishes first", () => {
    console.log(["concurrent-first", "passing", "log-line"].join("-"));
    markLaterPassed();
  });
});
test("failing test that logs", async () => {
  console.log(["failing", "test-log-line"].join("-"));
  await Promise.resolve();
  expect(1).toBe(2);
});
test("failing test that logs a value it later changes", () => {
  const state = { phase: ["phase", "at-log-time"].join("-") };
  console.log(state);
  console.info(["%s", "scored", "%d"].join(" "), ["format", "name"].join("-"), 42);
  state.phase = ["phase", "after-the-log"].join("-");
  expect(1).toBe(2);
});
let seed = 20261204;
function next(limit: number): number {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
}
function generated(depth: number): unknown {
  const kind = next(depth > 2 ? 4 : 7);
  if (kind === 0) return next(1000);
  if (kind === 1) return ["text", next(1000)].join("-");
  if (kind === 2) return next(2) === 0;
  if (kind === 3) return null;
  const children = Array.from({ length: 1 + next(3) }, () => generated(depth + 1));
  if (kind === 4) return children;
  if (kind === 5) return new Map(children.map((child, index) => [index, child]));
  return Object.fromEntries(children.map((child, index) => [["key", index].join(""), child]));
}
function changeAfterLog(value: unknown): void {
  const changed = ["changed", "after", "log"].join("-");
  if (Array.isArray(value)) {
    value.forEach(changeAfterLog);
    value.push(changed);
  } else if (value instanceof Map) {
    value.forEach(changeAfterLog);
    value.set(changed, changed);
  } else if (typeof value === "object" && value !== null) {
    Object.values(value).forEach(changeAfterLog);
    Object.assign(value, { [changed]: changed });
  }
}
const generatedRows = Array.from({ length: 40 }, (_unused, row) => [
  ["generated-row", row].join("-"),
  generated(0),
  generated(0),
]);
function logGeneratedRows(block: string): void {
  console.log([block, "begin"].join("-"));
  for (const row of generatedRows) console.log(...row);
  console.log([block, "end"].join("-"));
}
logGeneratedRows("direct");
test("failing test that logs generated values it later changes", () => {
  logGeneratedRows("replayed");
  generatedRows.forEach(changeAfterLog);
  expect(1).toBe(2);
});
`;

const fiveFailures = `import { expect, test } from "bun:test";
for (let index = 1; index <= 5; index += 1) {
  test(\`planted failure \${index}\`, () => {
    expect(index).toBe(0);
  });
}
`;

function fixturePackage(testSource = fixtureTests): string {
  const dir = folder("test-output-");
  writeFileSync(
    join(dir, "bunfig.toml"),
    readFileSync(join(ROOT, "bunfig.toml"), "utf8").replace(
      "./tests/support/test-run-folder.ts",
      preload,
    ),
  );
  writeFileSync(join(dir, "fixture.test.ts"), testSource);
  return dir;
}

function run(command: string[], cwd: string, env: Record<string, string>) {
  const child = Bun.spawnSync(command, {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    ...childTimeout,
  });
  return {
    exitCode: child.exitCode,
    output: `${child.stdout.toString()}${child.stderr.toString()}`,
  };
}

function loggedBlock(output: string, block: string): string {
  const begin = output.indexOf(`${block}-begin\n`);
  const end = output.indexOf(`${block}-end\n`);
  expect(begin).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(begin);
  return output.slice(begin + `${block}-begin\n`.length, end);
}

test("a passing test prints no pass line and no console output, and a failing test prints both", () => {
  const dir = fixturePackage();
  const { exitCode, output } = run(
    [process.execPath, "test", "fixture.test.ts"],
    dir,
    {},
  );
  expect(exitCode, output).toBe(1);
  expect(output).not.toContain("(pass)");
  expect(output).toContain("(fail) failing test that logs");
  expect(output).toContain("failing-test-log-line");
  expect(output).toContain("table-row-log-line-2");
  expect(output).not.toContain("table-row-log-line-1");
  expect(output).not.toContain("passing-test-log-line");
  expect(output).toContain("concurrent-failing-log-line");
  expect(output).not.toContain("concurrent-passing-log-line");
  expect(output).not.toContain("(fail) table row holding a function");
  expect(output).toContain(
    'Console output held from test "concurrent test that times out"',
  );
  expect(output).toContain("concurrent-timeout-log-line");
  expect(output).toContain("after-each-failure-log-line");
  expect(output).toContain("failing-body-then-hook-log-line");
  expect(output).not.toContain("earlier-passing-log-line");
  expect(output).toContain("callback-hook-failure-log-line");
  expect(output).toContain("concurrent-first-passing-log-line");
  expect(output).not.toContain("concurrent-last-passing-log-line");
  expect(output).toMatch(/^ 8 pass\n 9 fail\n 1 error$/m);
});

test("a failing test's replay shows each value as it was when logged", () => {
  const { output } = run(
    [process.execPath, "test", "fixture.test.ts"],
    fixturePackage(),
    {},
  );
  expect(output).toContain('phase: "phase-at-log-time"');
  expect(output).not.toContain("phase-after-the-log");
  expect(output).toContain("format-name scored 42");
});

test("a failing test's replay of generated values matches what the console printed before they changed", () => {
  const { output } = run(
    [process.execPath, "test", "fixture.test.ts"],
    fixturePackage(),
    {},
  );
  const direct = loggedBlock(output, "direct");
  expect(direct).toContain("generated-row-0 ");
  expect(direct).toContain("generated-row-39 ");
  expect(direct).toContain("Map(");
  expect(direct).toContain("key0: ");
  expect(direct).not.toContain("changed-after-log");
  expect(loggedBlock(output, "replayed")).toBe(direct);
});

test("test-run writes a JUnit report under CI, skips it outside CI, and keeps a caller's --reporter-outfile", () => {
  const ciDir = fixturePackage();
  const localDir = fixturePackage();
  const customDir = fixturePackage();
  const defaultReport = (dir: string) =>
    join(dir, ".test-results", "junit.xml");
  const customReport = join(customDir, "custom-junit.xml");

  const ciRun = run(
    [process.execPath, testRunScript, "fixture.test.ts"],
    ciDir,
    {
      CI: "true",
    },
  );
  expect(ciRun.exitCode, ciRun.output).toBe(1);
  const localRun = run(
    [process.execPath, testRunScript, "fixture.test.ts"],
    localDir,
    { CI: "" },
  );
  expect(localRun.exitCode, localRun.output).toBe(1);
  const customRun = run(
    [
      process.execPath,
      testRunScript,
      "fixture.test.ts",
      "--reporter=junit",
      `--reporter-outfile=${customReport}`,
    ],
    customDir,
    { CI: "true" },
  );
  expect(customRun.exitCode, customRun.output).toBe(1);

  expect(readFileSync(defaultReport(ciDir), "utf8")).toContain(
    'name="failing test that logs"',
  );
  expect(existsSync(defaultReport(localDir))).toBe(false);
  expect(readFileSync(customReport, "utf8")).toContain(
    'name="failing test that logs"',
  );
  expect(existsSync(defaultReport(customDir))).toBe(false);
});

test("test:quick stops after 3 failures while full test runs all 5", () => {
  const dir = fixturePackage(fiveFailures);
  const templateManifest = JSON.parse(
    readFileSync(join(ROOT, "package.json"), "utf8"),
  ) as { scripts: Record<string, string> };
  const generatedManifest = JSON.parse(
    readFileSync(
      join(ROOT, "generated-repository", "settings", "package.json"),
      "utf8",
    ),
  ) as { scripts: Record<string, string> };

  for (const manifest of [templateManifest, generatedManifest]) {
    const quickScript = manifest.scripts["test:quick"];
    expect(quickScript).toBeDefined();
    const quickArgs = (quickScript ?? "")
      .replace(/^bun\s+scripts\/test-run\.ts\s*/, "")
      .split(/\s+/)
      .filter((part) => part !== "");
    const quick = run(
      [process.execPath, testRunScript, ...quickArgs, "fixture.test.ts"],
      dir,
      { CI: "" },
    );
    expect(quick.exitCode, quick.output).toBe(1);
    expect(quick.output).toContain("Ran 3 tests across 1 file.");
    expect(quick.output).toContain("Bailed out after 3 failures");
    expect(quick.output).not.toContain("planted failure 4");
  }

  const full = run([process.execPath, testRunScript, "fixture.test.ts"], dir, {
    CI: "",
  });
  expect(full.exitCode, full.output).toBe(1);
  expect(full.output).toContain(" 5 fail\n");
});

test(
  ".coverage/lcov.info is written without a coverage table and returns on a Turborepo cache hit",
  () => {
    const dir = folder("test-output-cache-");
    initRepository(dir);
    for (const file of [
      ".gitignore",
      "turbo.json",
      "bun.lock",
      "tsconfig.json",
      "tsconfig.base.json",
    ])
      cpSync(join(ROOT, file), join(dir, file));
    linkInstalledPackages(dir);
    writeFileSync(
      join(dir, "src-sample.ts"),
      "export function double(value: number): number {\n  return value * 2;\n}\n",
    );
    writeFileSync(
      join(dir, "sample.test.ts"),
      'import { expect, test } from "bun:test";\nimport { double } from "./src-sample.ts";\ntest("doubles", () => {\n  expect(double(3)).toBe(6);\n});\n',
    );
    writeFileSync(
      join(dir, "bunfig.toml"),
      readFileSync(join(ROOT, "bunfig.toml"), "utf8").replace(
        "./tests/support/test-run-folder.ts",
        preload,
      ),
    );
    const manifest = JSON.parse(
      readFileSync(join(ROOT, "package.json"), "utf8"),
    ) as {
      name: string;
      private: boolean;
      devEngines: unknown;
      scripts: Record<string, string>;
    };
    writeFileSync(
      join(dir, "package.json"),
      `${JSON.stringify(
        {
          name: manifest.name,
          private: manifest.private,
          devEngines: manifest.devEngines,
          scripts: {
            test: `bun ${JSON.stringify(testRunScript)} sample.test.ts`,
          },
        },
        null,
        2,
      )}\n`,
    );
    commitEverything(dir, "fixture sample test");

    const first = summarizedRun(dir, ["test"]);
    expect(first.tasks.get("test")?.cacheStatus).toBe("MISS");
    const lcovPath = join(dir, ".coverage", "lcov.info");
    expect(existsSync(lcovPath)).toBe(true);
    const lcov = readFileSync(lcovPath, "utf8");
    expect(lcov).toContain("src-sample.ts");

    rmSync(join(dir, ".coverage"), { recursive: true, force: true });
    expect(existsSync(lcovPath)).toBe(false);

    const second = summarizedRun(dir, ["test"]);
    expect(second.tasks.get("test")?.cacheStatus).toBe("HIT");
    expect(existsSync(lcovPath)).toBe(true);
    expect(readFileSync(lcovPath, "utf8")).toBe(lcov);
  },
  processWatchdog(2),
);

test("the workflows upload JUnit artifacts on every run and only warn when a test job wrote none, since turbo run test --affected can select no package", () => {
  const uploads = [
    [
      ".github/workflows/ci.yml",
      "      - name: Upload shard JUnit test report\n        if: always()\n        uses: actions/upload-artifact@v4\n        with:\n          name: test-results-${{ matrix.shard }}\n          path: .test-results/junit.xml\n          include-hidden-files: true\n          # Warn, not error: `turbo run test --affected` can select no package,\n          # so no report is written. The test run in each package still refuses a run that ended early.\n          if-no-files-found: warn\n",
    ],
    [
      "generated-repository/hosted-check/ci.yml",
      "      - name: Upload JUnit test report\n        if: always()\n        uses: actions/upload-artifact@v4\n        with:\n          name: test-results\n          path: .test-results/junit.xml\n          include-hidden-files: true\n          # Warn, not error: `turbo run test --affected` can select no package,\n          # so no report is written. The test run in each package still refuses a run that ended early.\n          if-no-files-found: warn\n",
    ],
    [
      "generated-repository/overlay/.github/workflows/hosted-check.yml",
      '      - name: Upload JUnit test report\n        if: always()\n        uses: actions/upload-artifact@v4\n        with:\n          name: test-results\n          path: "**/.test-results/junit.xml"\n          include-hidden-files: true\n          # Warn, not error: `turbo run test --affected` can select no package,\n          # so no report is written. The test run in each package still refuses a run that ended early.\n          if-no-files-found: warn\n',
    ],
  ] as const;
  expect(
    uploads.map(([path, step]) => ({
      path,
      uploadsAndWarns: readFileSync(join(ROOT, path), "utf8").includes(step),
    })),
  ).toEqual(uploads.map(([path]) => ({ path, uploadsAndWarns: true })));
});

test("both bunfig.toml, turbo.json and .gitignore carry the agent test-output settings", () => {
  for (const [file, notCovered] of [
    ["bunfig.toml", "tests/template/**"],
    ["generated-repository/settings/bunfig.toml", "tests/**"],
  ] as const) {
    const bunfig = readFileSync(join(ROOT, file), "utf8");
    expect(bunfig).toContain("onlyFailures = true");
    expect(bunfig).toContain("coverage = true");
    expect(bunfig).toContain('coverageReporter = ["lcov"]');
    expect(bunfig).toContain('coverageDir = ".coverage"');
    expect(bunfig).toContain(`coveragePathIgnorePatterns = ["${notCovered}"]`);
  }
  expect(readFileSync(join(ROOT, "bunfig.toml"), "utf8")).toContain(
    'pathIgnorePatterns = ["generated-repository/**"]',
  );
  expect(
    readFileSync(
      join(ROOT, "generated-repository/settings/bunfig.toml"),
      "utf8",
    ),
  ).not.toContain("pathIgnorePatterns");

  for (const file of [
    ".gitignore",
    "generated-repository/settings/.gitignore",
  ]) {
    const ignore = readFileSync(join(ROOT, file), "utf8");
    expect(ignore).toContain(".coverage/");
    expect(ignore).toContain(".test-results/");
  }

  for (const file of [
    "turbo.json",
    "generated-repository/settings/turbo.json",
  ]) {
    const turboConfig = JSON.parse(readFileSync(join(ROOT, file), "utf8")) as {
      tasks: { test: { outputs: string[] } };
    };
    expect(turboConfig.tasks.test.outputs).toEqual([
      ".coverage/**",
      ".test-results/**",
    ]);
  }
});
