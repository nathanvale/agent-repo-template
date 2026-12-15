import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  doctorFixture,
  runDoctorScript,
} from "../../support/doctor-fixture.ts";

const { withToolchain, cleanup } = doctorFixture();

afterAll(cleanup);

const testArea = "src/cli.ts";
const testAreaArgs = ["test", "area"];

describe("test:area", () => {
  const declared = [
    { name: "template", folder: "tests", holds: "files" },
    {
      name: "kernel",
      folder: "tests/kernel",
      holds: "files",
      subfolders: true,
    },
  ];
  const description = (testAreas: object[]) =>
    JSON.stringify({
      web: "https://github.com/owner/fixture",
      checkCommitsSince: "0123456789abcdef0123456789abcdef01234567",
      testAreas,
    });
  const probe = {
    "repository.json": description(declared),
    "tests/kernel/probe/probe.test.ts":
      'import { test } from "bun:test";\ntest("chosen case", () => {});\ntest("other case", () => {});\n',
    "tests/kernel/probe-seam.test.ts":
      'import { test } from "bun:test";\ntest("chosen seam case", () => {});\n',
    "tests/first.test.ts":
      'import { test } from "bun:test";\ntest("first root case", () => {});\n',
    "tests/second.test.ts":
      'import { test } from "bun:test";\ntest("second root case", () => {});\n',
  };

  test("an unknown area exits 3 listing the areas found on disk from any working directory", () => {
    const root = withToolchain("6.0.2", probe);
    const result = runDoctorScript(
      root,
      testArea,
      [...testAreaArgs, "nope"],
      join(root, "scripts"),
    );

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stderr).toContain(
      'Unknown area "nope". Valid areas: kernel, probe, template. Repair:',
    );
  });

  test("no area exits 3 listing the areas found on disk with a Repair", () => {
    const result = runDoctorScript(
      withToolchain("6.0.2", probe),
      testArea,
      testAreaArgs,
    );

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stderr).toContain(
      "No area given. Valid areas: kernel, probe, template. Repair: pass one of the valid areas listed above, then run bun run test:area again.",
    );
  });

  test("an area runs only its own folder and passes options to bun test", () => {
    const result = runDoctorScript(withToolchain("6.0.2", probe), testArea, [
      ...testAreaArgs,
      "probe",
      "-t",
      "chosen",
    ]);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(0);
    expect(result.stdout).toContain(" 1 pass");
    expect(result.stdout).toContain(" 1 filtered out");
    expect(result.stdout).toContain("Ran 1 test across 1 file.");
  });

  test("a declared area that holds no test file fails, naming it, and runs nothing", () => {
    const root = withToolchain("6.0.2", {
      ...probe,
      "repository.json": description([
        ...declared,
        { name: "lost", folder: "tests/lost", holds: "folder" },
      ]),
    });
    const result = runDoctorScript(root, testArea, [
      ...testAreaArgs,
      "template",
    ]);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stderr).toContain(
      "repository.json has test areas with no test file: lost (tests/lost). Repair: restore their tests, or remove them from testAreas, then run bun run test:area <area> again.",
    );
  });

  test("two declared areas with one name fail, naming both folders, and run nothing", () => {
    const root = withToolchain("6.0.2", {
      ...probe,
      "repository.json": description([
        ...declared,
        { name: "template", folder: "tests/more", holds: "folder" },
      ]),
      "tests/more/more.test.ts":
        'import { test } from "bun:test";\ntest("more case", () => {});\n',
    });

    const result = runDoctorScript(root, testArea, [...testAreaArgs, "kernel"]);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stderr).toContain(
      "repository.json gives one test area name to several folders: template (tests, tests/more). Repair: rename an area in testAreas, or a subfolder, then run bun run test:area <area> again.",
    );
  });

  test("a subfolder named like a declared area fails, naming both folders, and runs nothing", () => {
    const root = withToolchain("6.0.2", {
      ...probe,
      "tests/kernel/template/template.test.ts":
        'import { test } from "bun:test";\ntest("subfolder case", () => {});\n',
    });

    const result = runDoctorScript(root, testArea, [...testAreaArgs, "kernel"]);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stderr).toContain(
      "repository.json gives one test area name to several folders: template (tests, tests/kernel/template). Repair: rename an area in testAreas, or a subfolder, then run bun run test:area <area> again.",
    );
  });

  test("an area whose test files sit only in its subfolders is not empty, and each subfolder runs", () => {
    const root = withToolchain("6.0.2", {
      ...probe,
      "repository.json": description([
        ...declared,
        {
          name: "nested",
          folder: "tests/nested",
          holds: "files",
          subfolders: true,
        },
      ]),
      "tests/nested/deep/deep.test.ts":
        'import { test } from "bun:test";\ntest("deep case", () => {});\n',
    });
    const result = runDoctorScript(root, testArea, [...testAreaArgs, "deep"]);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(0);
    expect(result.stdout).toContain("Ran 1 test across 1 file.");
  });

  test("the template area runs only the test files directly under tests", () => {
    const result = runDoctorScript(withToolchain("6.0.2", probe), testArea, [
      ...testAreaArgs,
      "template",
    ]);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(0);
    expect(result.stdout).toContain(" 2 pass");
    expect(result.stdout).toContain("Ran 2 tests across 2 files.");
  });
});
