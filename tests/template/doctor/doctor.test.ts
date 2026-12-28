import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { bunPin, bunSupportFloor } from "../../support/bun-pin.ts";
import {
  doctorFixture,
  fallowDoctor,
  runDoctorScript as run,
} from "../../support/doctor-fixture.ts";
import { readRealToolchainPin } from "../../support/mise-fixture.ts";

const { project, withToolchain, cleanup } = doctorFixture();
const repoPin = readRealToolchainPin();
const repoFloorRange = `>=${repoPin} <${String(Number(repoPin.split(".")[0]) + 1)}.0.0`;

function expectedPinStatus(floorText: string): string {
  return Bun.version === repoPin
    ? `ok bun: Bun ${repoPin} matches the toolchain pin (${repoPin}, Support floor ${floorText}).`
    : `WARN bun: D5: found Bun ${Bun.version}, above pinned Bun ${repoPin} (Support floor ${floorText}).`;
}

afterAll(cleanup);

const doctor = "src/cli.ts";
const doctorArgs = ["doctor"];

describe("doctor", () => {
  function bunRepair(floor: string) {
    const result = run(
      project(bunSupportFloor(floor), {
        "mise.toml": `min_version = "2026.11.13"\n\n[tools]\nbun = "${floor}"\n`,
      }),
      doctor,
      doctorArgs,
    );
    const segment = result.stderr
      .split("FAIL bun: ")[1]
      ?.split(/ (?:ok|FAIL|WARN) [a-z-]+:/)[0];
    const line = segment === undefined ? undefined : `FAIL bun: ${segment}`;
    return {
      exitCode: result.exitCode,
      stdout: result.stdout,
      output: `${result.stderr}${result.stdout}`,
      line,
      repair: line?.split("Repair: ")[1],
    };
  }

  test("a running Bun older than the Support floor fails, naming both versions and the repair", () => {
    const { exitCode, stdout, output, line } = bunRepair("99.0.0");

    expect(exitCode, output).toBe(3);
    expect(stdout).toMatch(/^(?:Diagnostics: [^\n]+\.jsonl\n)?$/);
    expect(line).toBe(
      `FAIL bun: D4: found Bun ${Bun.version}, below Support floor >=99.0.0 <100.0.0, pinned 99.0.0. Repair: run mise install --locked. Then run each command as mise exec bun@99.0.0 -- <command>. If mise reports bun@99.0.0 missing, run mise install --locked first. In a hosted check, pin bun = "99.0.0" in mise.toml so mise install --locked installs it.`,
    );
  });

  test("a running Bun newer than the Support floor passes when within the upper bound", () => {
    const result = run(project(bunSupportFloor("1.0.0")), doctor, doctorArgs);

    expect(result.stderr).toContain(expectedPinStatus(">=1.0.0 <2.0.0"));
  });

  test("a running Bun at or above the Support floor upper bound fails D4", () => {
    const { exitCode, output, line } = bunRepair("0.0.1");

    expect(exitCode, output).toBe(3);
    expect(line).toContain(
      `FAIL bun: D4: found Bun ${Bun.version}, above upper bound of Support floor >=0.0.1 <1.0.0, pinned 0.0.1.`,
    );
    expect(line).toContain("Repair: run mise install --locked.");
  });

  test.each([
    [
      "the required Bun is installed and another is first on PATH",
      "run each command as mise exec bun@99.0.0 -- <command>.",
    ],
    [
      "the required Bun is not installed",
      "If mise reports bun@99.0.0 missing, run mise install --locked first.",
    ],
    [
      "the job runs in a hosted check",
      'In a hosted check, pin bun = "99.0.0" in mise.toml so mise install --locked installs it.',
    ],
  ])("the Bun repair covers the case where %s", (_case, route) => {
    const { repair } = bunRepair("99.0.0");
    expect(repair).toContain(route);
    expect(repair).not.toContain("setup-bun");
    expect(repair).not.toContain("bun-version");
  });

  test("every bun command in the Bun repair runs through the pinned Bun", () => {
    const { repair } = bunRepair("99.0.0");

    expect(repair).not.toContain("new shell");
    expect(repair?.match(/(?<!-- )\bbun (install|run|test|x)\b/g)).toBeNull();
  });

  test("a Bun Support floor listed after another package manager is the one compared", () => {
    const result = run(
      project({
        devEngines: {
          packageManager: [
            { name: "npm", version: "10.0.0", onFail: "error" },
            { name: "bun", version: `>=${repoPin}`, onFail: "error" },
          ],
        },
      }),
      doctor,
      doctorArgs,
    );

    expect(result.stderr).toContain(expectedPinStatus(`>=${repoPin}`));
  });

  test("a corepack Support floor with a hash suffix compares only its version", () => {
    const result = run(
      project(bunSupportFloor(`${repoPin}+sha512.abc`)),
      doctor,
      doctorArgs,
    );

    expect(result.stderr).toContain(
      expectedPinStatus(
        `>=${repoPin}+sha512.abc <${String(Number(repoPin.split(".")[0]) + 1)}.0.0`,
      ),
    );
  });

  test.each([
    ["missing", {}],
    [
      "malformed",
      {
        devEngines: {
          packageManager: { name: "npm", version: "10.0.0", onFail: "error" },
        },
      },
    ],
    [
      "versionless",
      { devEngines: { packageManager: { name: "bun", onFail: "error" } } },
    ],
    [
      "null-version",
      {
        devEngines: {
          packageManager: { name: "bun", version: null, onFail: "error" },
        },
      },
    ],
    ["exact-without-range", bunPin(repoPin)],
    [
      "lenient",
      {
        devEngines: {
          packageManager: {
            name: "bun",
            version: `>=${repoPin}`,
            onFail: "warn",
          },
        },
      },
    ],
    [
      "unenforced",
      {
        devEngines: {
          packageManager: { name: "bun", version: `>=${repoPin}` },
        },
      },
    ],
  ])("a %s Support floor fails with a repair", (kind, manifest) => {
    const result = run(project(manifest), doctor, doctorArgs);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stdout).toMatch(/^(?:Diagnostics: [^\n]+\.jsonl\n)?$/);
    expect(result.stderr).toContain("FAIL bun: D6:");
    expect(result.stderr).toContain("devEngines.packageManager.version");
    if (
      kind === "missing" ||
      kind === "malformed" ||
      kind === "versionless" ||
      kind === "null-version"
    )
      expect(result.stderr).toContain("has no Bun Support floor");
  });

  test("the supported Bun without node_modules fails with the install repair", () => {
    const result = run(
      project(bunSupportFloor(repoPin), {}, false),
      doctor,
      doctorArgs,
    );

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(1);
    expect(result.stderr.trimEnd()).toContain(
      "Repair: bun install --frozen-lockfile.",
    );
  });

  test("an empty node_modules fails on one toolchain line ending in the repair", () => {
    const result = run(
      project(bunSupportFloor(repoPin), { "node_modules/.keep": "" }),
      doctor,
      doctorArgs,
    );

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stdout).toMatch(/^(?:Diagnostics: [^\n]+\.jsonl\n)?$/);
    const toolchainMatches = result.stderr.match(/FAIL toolchain: /g) ?? [];
    expect(toolchainMatches).toHaveLength(1);
    const segment = result.stderr
      .split("FAIL toolchain: ")[1]
      ?.split(/ (?:ok|FAIL|WARN) [a-z]+:| Done when/)[0];
    expect(segment).toEndWith(" Repair: bun install --frozen-lockfile.");
  });

  test("a drifted lint backend fails the toolchain check", () => {
    const result = run(withToolchain("6.0.3"), doctor, doctorArgs);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stdout).toMatch(/^(?:Diagnostics: [^\n]+\.jsonl\n)?$/);
    expect(result.stderr).toContain(
      "FAIL toolchain: The installed lint, compiler and semantic backends do not match the accepted toolchain. Repair: bun install --frozen-lockfile.",
    );
  });

  test("the accepted toolchain passes from any working directory", () => {
    const root = withToolchain("6.0.2");
    const result = run(root, doctor, doctorArgs, join(root, "scripts"));

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(0);
    expect(result.stdout).toContain(expectedPinStatus(repoFloorRange));
    expect(result.stdout).toContain(
      "ok toolchain: node_modules resolves the accepted lint, compiler and semantic backends.",
    );
    expect(result.stdout).toContain("ok fallow: fallow doctor passes.");
  });

  test("a fallow doctor warning is reported with its repair and does not fail", () => {
    const report = {
      status: "warn",
      checks: [
        {
          id: "root",
          status: "pass",
          message: "Project root is an accessible directory.",
        },
        {
          id: "cache",
          status: "warn",
          message:
            "Extraction cache would not be reused: cache format version changed",
          remediation: {
            command: "fallow dead-code --quiet",
            cwd: ".",
            mutating: false,
          },
        },
      ],
    };
    const result = run(
      withToolchain("6.0.2", {}, fallowDoctor(report)),
      doctor,
      doctorArgs,
    );

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(0);
    expect(result.stdout).toContain(
      "WARN fallow: cache: Extraction cache would not be reused: cache format version changed. Repair: run fallow dead-code --quiet from the repository root.",
    );
  });

  test("a project fallow doctor calls not ready fails on the failing check", () => {
    const report = {
      status: "fail",
      checks: [
        { id: "cache", status: "warn", message: "Cache is cold." },
        {
          id: "config",
          status: "fail",
          message: "The config file .fallowrc.json could not be parsed.",
        },
      ],
    };
    const result = run(
      withToolchain("6.0.2", {}, fallowDoctor(report, 2)),
      doctor,
      doctorArgs,
    );

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stdout).toMatch(/^(?:Diagnostics: [^\n]+\.jsonl\n)?$/);
    expect(result.stderr).toContain(
      "FAIL fallow: config: The config file .fallowrc.json could not be parsed. Repair: run node_modules/.bin/fallow doctor for the details.",
    );
  });

  test("fallow doctor output that is not a readiness report fails", () => {
    const result = run(
      withToolchain("6.0.2", {}, fallowDoctor("error: unknown command", 2)),
      doctor,
      doctorArgs,
    );

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stdout).toMatch(/^(?:Diagnostics: [^\n]+\.jsonl\n)?$/);
    expect(result.stderr).toContain(
      "FAIL fallow: fallow doctor exited 2 without a readiness report. Repair: bun install --frozen-lockfile, then run node_modules/.bin/fallow doctor to read its error.",
    );
  });

  test("a run with a FAIL line ends on the line that says when the repair is done", () => {
    const result = run(project(bunSupportFloor(repoPin)), doctor, doctorArgs);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stdout).toMatch(/^(?:Diagnostics: [^\n]+\.jsonl\n)?$/);
    expect(result.stderr).toContain("Done when bun run doctor passes.");
  });

  test("a run with no FAIL line does not say when a repair is done", () => {
    const result = run(withToolchain("6.0.2"), doctor, doctorArgs);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(0);
    expect(result.stdout).not.toContain("Done when");
  });

  test("an installed toolchain without fallow fails with the install repair", () => {
    const result = run(withToolchain("6.0.2", {}, null), doctor, doctorArgs);

    expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
    expect(result.stdout).toMatch(/^(?:Diagnostics: [^\n]+\.jsonl\n)?$/);
    expect(result.stderr).toContain(
      "FAIL fallow: node_modules/.bin/fallow is missing. Repair: bun install --frozen-lockfile.",
    );
  });
});
