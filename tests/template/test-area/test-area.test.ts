import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  runTestArea,
  type TestAreaOutcome,
} from "../../../src/test-area/test-area.ts";
import {
  doctorKernelFiles,
  testRunFiles,
} from "../../support/fixture-files.ts";
import { bunSupportFloor } from "../../support/bun-pin.ts";
import { readRealToolchainPin } from "../../support/mise-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const repoPin = readRealToolchainPin();
const folders: string[] = [];

afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true });
});

const ledgerName = "ran.log";

function probe(name: string, body = ""): string {
  return probeCases([name], body);
}

function probeCases(names: string[], body = ""): string {
  const cases = names
    .map(
      (name) => `test("${name} case", () => {
  appendFileSync(join(process.cwd(), "${ledgerName}"), "${name}\\n");
${body}});
`,
    )
    .join("");
  return `import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "bun:test";
${cases}`;
}

const toolchain: Record<string, string> = {
  "node_modules/typescript-eslint/package.json":
    '{"name":"typescript-eslint","main":"index.js"}',
  "node_modules/typescript-eslint/index.js": "module.exports = {};",
  "node_modules/typescript/package.json":
    '{"name":"typescript","version":"6.0.2","main":"index.js"}',
  "node_modules/typescript/index.js": 'module.exports = { version: "6.0.2" };',
  "node_modules/@typescript/native/package.json": '{"version":"7.1.1-rc"}',
  "node_modules/fallow-type-aware/package.json":
    '{"name":"fallow-type-aware","version":"3.43.2"}',
  "node_modules/fallow-type-aware/node_modules/typescript/package.json":
    '{"version":"7.0.2"}',
  "node_modules/.bin/tsc": "#!/bin/sh\necho 'Version 7.1.1-rc'\n",
  "node_modules/.bin/fallow":
    '#!/bin/sh\necho \'{"status":"pass","checks":[]}\'\n',
};

function description(testAreas: object[]): string {
  return JSON.stringify({
    web: "https://github.com/owner/fixture",
    checkCommitsSince: "0123456789abcdef0123456789abcdef01234567",
    testAreas,
  });
}

const declared = [
  { name: "template", folder: "tests", holds: "files" },
  {
    name: "kernel",
    folder: "tests/kernel",
    holds: "files",
    subfolders: true,
  },
];

const files: Record<string, string> = {
  "repository.json": description(declared),
  "tests/kernel/probe/probe.test.ts": probeCases([
    "probe-chosen",
    "probe-other",
  ]),
  "tests/kernel/probe-seam.test.ts": probe("seam"),
  "tests/first.test.ts": probe("first"),
  "tests/second.test.ts": probe("second"),
  "tests/helper.ts": probe("helper"),
  "tests/notatest.ts": probe("notatest"),
};

function rootWith(
  extra: Record<string, string> = {},
  pin: string | null = repoPin,
): string {
  const root = testFolder("test-area-");
  folders.push(root);
  const written = {
    ...toolchain,
    ...doctorKernelFiles(),
    ...testRunFiles(),
    ...(pin === null ? {} : { "package.json": packageManifest(pin) }),
    ...files,
    ...extra,
  };
  for (const [path, content] of Object.entries(written)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  for (const binary of ["tsc", "fallow"])
    chmodSync(join(root, "node_modules/.bin", binary), 0o755);
  return root;
}

function packageManifest(pin: string): string {
  return JSON.stringify(bunSupportFloor(pin));
}

function outputOf(outcome: TestAreaOutcome): string {
  switch (outcome.kind) {
    case "passed":
    case "failed":
      return outcome.output;
    case "not-ready":
      return outcome.report;
    case "empty":
    case "shared":
    case "unknown":
      return JSON.stringify(outcome);
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

function ran(root: string): string[] {
  const ledger = join(root, ledgerName);
  return existsSync(ledger)
    ? readFileSync(ledger, "utf8").split("\n").filter(Boolean).sort()
    : [];
}

describe("runTestArea", () => {
  test("an unknown area is refused, listing the areas found on disk, sorted", async () => {
    const root = rootWith();
    const outcome = await runTestArea(root, "nope");

    expect(outcome).toEqual({
      kind: "unknown",
      area: "nope",
      valid: ["kernel", "probe", "template"],
    });
    expect(ran(root)).toEqual([]);
  });

  test("no area given is refused as an unknown area", async () => {
    const root = rootWith();
    const outcome = await runTestArea(root, "");

    expect(outcome).toEqual({
      kind: "unknown",
      area: "",
      valid: ["kernel", "probe", "template"],
    });
  });

  test("an area runs only its own folder, from the root, and passes options to bun test", async () => {
    const root = rootWith();
    const outcome = await runTestArea(root, "probe", ["-t", "probe-chosen"]);

    expect(outcome.kind, outputOf(outcome)).toBe("passed");
    expect(ran(root)).toEqual(["probe-chosen"]);
    expect(outputOf(outcome)).toContain(
      Bun.version === repoPin
        ? `ok bun: Bun ${repoPin} matches`
        : `WARN bun: D5: found Bun ${Bun.version}, above mise.toml bun pin ${repoPin}`,
    );
    expect(outputOf(outcome)).toContain("ok toolchain: ");
    expect(outputOf(outcome)).toContain("ok fallow: fallow doctor passes.");
  });

  test("the template area runs only the test files directly under its folder", async () => {
    const root = rootWith();
    const outcome = await runTestArea(root, "template");

    expect(outcome.kind, outputOf(outcome)).toBe("passed");
    expect(ran(root)).toEqual(["first", "second"]);
  });

  test("a folder area never runs a sibling file whose name starts with its own", async () => {
    const root = rootWith();
    const outcome = await runTestArea(root, "probe");

    expect(outcome.kind, outputOf(outcome)).toBe("passed");
    expect(ran(root)).toEqual(["probe-chosen", "probe-other"]);
  });

  test("the kernel area runs its own files and not its subfolders", async () => {
    const root = rootWith();
    const outcome = await runTestArea(root, "kernel");

    expect(outcome.kind, outputOf(outcome)).toBe("passed");
    expect(ran(root)).toEqual(["seam"]);
  });

  test("a directory named like a test file is not run as one", async () => {
    const root = rootWith({
      "tests/folder.test.ts/inside.test.ts": probe("inside"),
    });
    const outcome = await runTestArea(root, "template");

    expect(outcome.kind, outputOf(outcome)).toBe("passed");
    expect(ran(root)).toEqual(["first", "second"]);
  });

  test("a folder area runs every test file under it, at any depth", async () => {
    const root = rootWith({
      "repository.json": description([
        ...declared,
        { name: "deep", folder: "tests/deep", holds: "folder" },
      ]),
      "tests/deep/a/b/c.test.ts": probe("c"),
      "tests/deep/top.test.ts": probe("top"),
      "tests/deep/a/skip.ts": probe("skip"),
    });
    const outcome = await runTestArea(root, "deep");

    expect(outcome.kind, outputOf(outcome)).toBe("passed");
    expect(ran(root)).toEqual(["c", "top"]);
  });

  test("a declared area whose folder is missing fails, naming it, and runs nothing", async () => {
    const root = rootWith({
      "repository.json": description([
        ...declared,
        { name: "lost", folder: "tests/lost", holds: "folder" },
      ]),
    });
    const outcome = await runTestArea(root, "template");

    expect(outcome).toEqual({ kind: "empty", areas: ["lost (tests/lost)"] });
    expect(ran(root)).toEqual([]);
  });

  test("a files area whose folder is missing fails, naming it", async () => {
    const root = rootWith({
      "repository.json": description([
        ...declared,
        { name: "gone", folder: "tests/gone", holds: "files" },
      ]),
    });
    const outcome = await runTestArea(root, "template");

    expect(outcome).toEqual({ kind: "empty", areas: ["gone (tests/gone)"] });
  });

  test("a declared area whose folder holds no test file fails, naming every such area", async () => {
    const root = rootWith({
      "repository.json": description([
        ...declared,
        { name: "bare", folder: "tests/bare", holds: "folder" },
        { name: "plain", folder: "tests/plain", holds: "files" },
      ]),
      "tests/bare/readme.txt": "no tests here\n",
      "tests/plain/notes.ts": "export {};\n",
    });
    const outcome = await runTestArea(root, "template");

    expect(outcome).toEqual({
      kind: "empty",
      areas: ["bare (tests/bare)", "plain (tests/plain)"],
    });
  });

  test("two declared areas with one name fail, naming both folders, and run nothing", async () => {
    const root = rootWith({
      "repository.json": description([
        ...declared,
        { name: "template", folder: "tests/more", holds: "folder" },
      ]),
      "tests/more/more.test.ts": probe("more"),
    });
    const outcome = await runTestArea(root, "kernel");

    expect(outcome).toEqual({
      kind: "shared",
      areas: ["template (tests, tests/more)"],
    });
    expect(ran(root)).toEqual([]);
  });

  test("a folder area whose only test file is buried deep is not empty", async () => {
    const root = rootWith({
      "repository.json": description([
        ...declared,
        { name: "buried", folder: "tests/buried", holds: "folder" },
      ]),
      "tests/buried/a/b/only.test.ts": probe("only"),
    });
    const outcome = await runTestArea(root, "buried");

    expect(outcome.kind, outputOf(outcome)).toBe("passed");
    expect(ran(root)).toEqual(["only"]);
  });

  test("several shared names are listed together, separated by a semicolon", async () => {
    const root = rootWith({
      "repository.json": description([
        ...declared,
        { name: "template", folder: "tests/more", holds: "folder" },
        { name: "kernel", folder: "tests/other", holds: "folder" },
      ]),
      "tests/more/more.test.ts": probe("more"),
      "tests/other/other.test.ts": probe("other"),
    });
    const outcome = await runTestArea(root, "kernel");

    expect(outcome).toEqual({
      kind: "shared",
      areas: [
        "template (tests, tests/more)",
        "kernel (tests/kernel, tests/other)",
      ],
    });
  });

  test("a subfolder named like a declared area fails, naming both folders", async () => {
    const root = rootWith({
      "tests/kernel/template/template.test.ts": probe("subfolder"),
    });
    const outcome = await runTestArea(root, "kernel");

    expect(outcome).toEqual({
      kind: "shared",
      areas: ["template (tests, tests/kernel/template)"],
    });
  });

  test("an area whose test files sit only in its subfolders is not empty, and each subfolder runs", async () => {
    const root = rootWith({
      "repository.json": description([
        ...declared,
        {
          name: "nested",
          folder: "tests/nested",
          holds: "files",
          subfolders: true,
        },
      ]),
      "tests/nested/deep/deep.test.ts": probe("deep"),
    });
    const outcome = await runTestArea(root, "deep");

    expect(outcome.kind, outputOf(outcome)).toBe("passed");
    expect(ran(root)).toEqual(["deep"]);
  });

  test("a failing doctor is not ready, keeps its findings, and runs no tests", async () => {
    const root = rootWith({}, null);
    const outcome = await runTestArea(root, "template");

    expect(outcome.kind, outputOf(outcome)).toBe("not-ready");
    expect(outputOf(outcome)).toContain(
      "FAIL bun: D6: package.json is missing, so devEngines.packageManager.version has no Bun Support floor.",
    );
    expect(outputOf(outcome)).toContain("Done when bun run doctor passes.");
    expect(ran(root)).toEqual([]);
  });

  test("the exit code of the bun test run is the failed exit code", async () => {
    const root = rootWith({
      "tests/exit.test.ts": probe("exit", "  process.exit(3);\n"),
    });
    const outcome = await runTestArea(root, "template");

    expect(outcome).toMatchObject({ kind: "failed", exitCode: 3 });
  });
});
