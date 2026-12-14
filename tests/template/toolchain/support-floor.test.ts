import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { programsAddon } from "agent-cli-kernel/addons/programs";
import { stateAddon } from "agent-cli-kernel/addons/state";
import {
  type BunSupportFloor,
  type BunVersion,
  checkToolchain,
  isBunSupportFloor,
  isBunVersion,
  judgeBunSupportFloor,
  readBunSupportFloor,
  supportFloorVersion,
} from "../../../scripts/check-toolchain.ts";
import { doctor } from "../../../src/doctor/doctor.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { setupCommand } from "../../../src/setup/command.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pathBoundary } from "../../../src/shared/programs.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import { bunPin, bunSupportFloor } from "../../support/bun-pin.ts";
import { setupFixture } from "../../support/setup-fixture.ts";
import {
  installSkills,
  sessionFreeEnvironment,
  turboSettings,
} from "../../support/doctor-home.ts";
import {
  fakeMiseAdapter,
  miseTomlWithBun,
  readRealMiseLock,
  readRealMiseToml,
  writeFixtureFiles,
} from "../../support/mise-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const folders: string[] = [];

afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

function requirePin(value: string): BunVersion {
  if (!isBunVersion(value)) throw new Error(`Expected BunVersion: ${value}`);
  return value;
}

function requireFloor(value: string): BunSupportFloor {
  if (!isBunSupportFloor(value))
    throw new Error(`Expected BunSupportFloor: ${value}`);
  return value;
}

describe("Bun Support floor and pin types", () => {
  test("verifying type guards distinguish BunVersion and BunSupportFloor", () => {
    const pin = requirePin("1.4.5");
    const floor = requireFloor(">=1.4.5");
    expect(isBunVersion("1.4.5")).toBe(true);
    expect(isBunVersion(">=1.4.5")).toBe(false);
    expect(isBunSupportFloor(">=1.4.5")).toBe(true);
    expect(isBunSupportFloor("1.4.5")).toBe(false);
    expect(supportFloorVersion(floor)).toBe(pin);

    const expectFloor = (value: BunSupportFloor): string => value;
    const expectPin = (value: BunVersion): string => value;
    expect(expectFloor(floor)).toBe(">=1.4.5");
    expect(expectPin(pin)).toBe("1.4.5");
    // @ts-expect-error BunVersion is not assignable to BunSupportFloor.
    expectFloor(pin);
    // @ts-expect-error BunSupportFloor is not assignable to BunVersion.
    expectPin(floor);
  });

  test("below floor fails D4 naming mise install --locked", () => {
    const findings = judgeBunSupportFloor({
      floorResult: readBunSupportFloor(bunSupportFloor("1.4.5")),
      pin: requirePin("1.4.5"),
      activeVersion: "1.4.4",
    });
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D4", "FAIL"],
    ]);
    expect(findings[0]?.detail).toContain("mise install --locked");
    expect(findings[0]?.detail).toContain("1.4.4");
    expect(findings[0]?.detail).toContain(">=1.4.5");
  });

  test("equal to floor and pin passes with zero findings", () => {
    const findings = judgeBunSupportFloor({
      floorResult: readBunSupportFloor(bunSupportFloor("1.4.5")),
      pin: requirePin("1.4.5"),
      activeVersion: "1.4.5",
    });
    expect(findings).toEqual([]);
  });

  test("above pin passes with D5 WARN naming the pin", () => {
    const findings = judgeBunSupportFloor({
      floorResult: readBunSupportFloor(bunSupportFloor("1.4.5")),
      pin: requirePin("1.4.5"),
      activeVersion: "1.5.0",
    });
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D5", "WARN"],
    ]);
    expect(findings[0]?.detail).toContain("1.5.0");
    expect(findings[0]?.detail).toContain("1.4.5");
  });

  test("between floor and pin warns D5 naming the pin and does not fail", () => {
    const findings = judgeBunSupportFloor({
      floorResult: readBunSupportFloor(bunSupportFloor("1.4.3")),
      pin: requirePin("1.4.5"),
      activeVersion: "1.4.4",
    });
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D5", "WARN"],
    ]);
    expect(findings[0]?.detail).toContain("1.4.5");
  });

  test("D3 symlink boundary: symlink to mise Bun passes, symlink to another Bun warns D3", () => {
    const dir = testFolder("support-floor-symlink-");
    folders.push(dir);
    const miseReal = join(dir, "mise-bun");
    const otherReal = join(dir, "homebrew-bun");
    const symlinkToMise = join(dir, "shim-to-mise");
    const symlinkToOther = join(dir, "shim-to-other");
    writeFileSync(miseReal, "#!/bin/sh\n");
    writeFileSync(otherReal, "#!/bin/sh\n");
    chmodSync(miseReal, 0o755);
    chmodSync(otherReal, 0o755);
    symlinkSync(miseReal, symlinkToMise);
    symlinkSync(otherReal, symlinkToOther);

    const sameTarget = judgeBunSupportFloor({
      floorResult: readBunSupportFloor(bunSupportFloor("1.4.5")),
      pin: requirePin("1.4.5"),
      activeVersion: "1.4.5",
      activePath: symlinkToMise,
      miseBunPath: miseReal,
    });
    expect(sameTarget).toEqual([]);

    const differentTarget = judgeBunSupportFloor({
      floorResult: readBunSupportFloor(bunSupportFloor("1.4.5")),
      pin: requirePin("1.4.5"),
      activeVersion: "1.4.5",
      activePath: symlinkToOther,
      miseBunPath: miseReal,
    });
    expect(
      differentTarget.map((finding) => [finding.id, finding.severity]),
    ).toEqual([["D3", "WARN"]]);
    expect(differentTarget[0]?.detail).toContain("outside mise");
  });

  test.each<[string, unknown, string]>([
    ["missing floor", {}, "1.4.5"],
    ["exact version without >=", bunPin("1.4.5"), "1.4.5"],
    ["caret range instead of >=", bunPin("^1.4.5"), "1.4.5"],
    ["malformed >= range", bunPin(">=latest"), "1.4.5"],
    ["floor above pin", bunSupportFloor("1.4.6"), "1.4.5"],
  ])(
    "D6 fails for %s naming devEngines.packageManager.version",
    (_label, manifest, pin) => {
      const findings = judgeBunSupportFloor({
        floorResult: readBunSupportFloor(manifest),
        pin: requirePin(pin),
        activeVersion: "1.4.5",
      });
      expect(findings.map((finding) => [finding.id, finding.severity])).toEqual(
        [["D6", "FAIL"]],
      );
      expect(findings[0]?.detail).toContain(
        "devEngines.packageManager.version",
      );
    },
  );
});

describe("checkToolchain, doctor, and setup with injected Bun version", () => {
  test("checkToolchain evaluates Support floor and active Bun version", async () => {
    const dir = testFolder("check-toolchain-floor-");
    folders.push(dir);
    writeFixtureFiles(dir, {
      "mise.toml": readRealMiseToml(),
      "mise.lock": readRealMiseLock(),
      "package.json": JSON.stringify(bunSupportFloor("1.4.5")),
    });
    const mise = fakeMiseAdapter({
      whichBun: { kind: "ok", path: "/mise/bun" },
    });

    const below = await checkToolchain({
      root: dir,
      mise,
      includeWorkflows: false,
      activeBunVersion: "1.4.4",
      activeBunPath: "/mise/bun",
    });
    expect(below.map((finding) => finding.id)).toEqual(["D4"]);

    const atPin = await checkToolchain({
      root: dir,
      mise,
      includeWorkflows: false,
      activeBunVersion: "1.4.5",
      activeBunPath: "/mise/bun",
    });
    expect(atPin).toEqual([]);

    const abovePin = await checkToolchain({
      root: dir,
      mise,
      includeWorkflows: false,
      activeBunVersion: "1.5.0",
      activeBunPath: "/mise/bun",
    });
    expect(abovePin.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D5", "WARN"],
    ]);
    expect(abovePin[0]?.detail).toContain("1.4.5");
  });

  test("doctor warns above pin and fails below floor with injected Bun version", async () => {
    const fixture = setupFixture("echo passing");
    folders.push(fixture.root, fixture.stateHome);
    const okAudit = () =>
      Promise.resolve({
        ok: true as const,
        exitCode: 0,
        stdout: "{}",
        stderr: "",
      });
    const mise = fakeMiseAdapter({
      whichBun: { kind: "ok", path: "/mise/bun" },
    });

    const below = await doctor(
      fixture.root,
      okAudit,
      { environment: {} },
      { mise, activeBunVersion: "1.4.4", activeBunPath: "/mise/bun" },
    );
    expect(below.ready).toBe(false);
    expect(below.results[0]?.status).toBe("FAIL");
    expect(below.results[0]?.detail).toContain("mise install --locked");

    const above = await doctor(
      fixture.root,
      okAudit,
      { environment: {} },
      { mise, activeBunVersion: "1.5.0", activeBunPath: "/mise/bun" },
    );
    expect(above.ready).toBe(true);
    expect(above.results[0]?.status).toBe("WARN");
    expect(above.results[0]?.detail).toContain("1.4.5");
  });

  test("setup without mise fails below floor and exits 0 at or above floor", async () => {
    const fixture = setupFixture("echo passing");
    const home = testFolder("setup-home-");
    folders.push(fixture.root, fixture.stateHome, home);
    installSkills(home, ["turborepo", "domain-modeling", "taxonomy-design"]);
    turboSettings(home, false);
    const missingMise = fakeMiseAdapter({
      version: { kind: "missing" },
    });

    const runWith = async (activeBunVersion: string) => {
      const stateDir = testFolder("setup-state-");
      folders.push(stateDir);
      const state = stateAddon({ root: stateDir, report: pendingIdentity });
      const paths = pathBoundary();
      const contract = contractFor({
        cli: "bun-typescript-template",
        commands: [
          pendingCommand(state, stateDir),
          setupCommand(
            state,
            stateDir,
            paths.parse,
            sessionFreeEnvironment({ TURBO_TELEMETRY_DISABLED: "1" }),
            {
              mise: missingMise,
              activeBunVersion,
              activeBunPath: "/fake/other-bun",
            },
          ),
        ] as const,
        causes: cliCauses,
        state: state.descriptor,
        installedAddons: ["programs", "state"],
      });
      paths.bind(contract.boundary.path);
      const run = runInProcess(contract, {
        emergencyRecord: state.emergencyRecord,
        addons: { programs: programsAddon() },
      });
      return await run([
        "setup",
        "--root",
        fixture.root,
        "--home",
        home,
        "--no-tasks",
      ]);
    };

    const below = await runWith("1.4.4");
    expect(below.kind).toBe("envelope");
    if (below.kind === "envelope") {
      expect(below.exitCode, below.envelope.message).not.toBe(0);
      expect(below.envelope.message).toContain("mise install --locked");
    }

    const atFloor = await runWith("1.4.5");
    expect(atFloor.kind).toBe("envelope");
    if (atFloor.kind === "envelope") {
      expect(atFloor.exitCode, atFloor.envelope.message).toBe(0);
    }

    const aboveFloor = await runWith("1.5.0");
    expect(aboveFloor.kind).toBe("envelope");
    if (aboveFloor.kind === "envelope") {
      expect(aboveFloor.exitCode, aboveFloor.envelope.message).toBe(0);
      expect(aboveFloor.envelope.message).toContain("1.4.5");
    }
  });

  test("mise.toml pin below floor fails checkToolchain D6", async () => {
    const dir = testFolder("check-toolchain-floor-above-pin-");
    folders.push(dir);
    writeFixtureFiles(dir, {
      "mise.toml": miseTomlWithBun(readRealMiseToml(), "1.4.5"),
      "mise.lock": readRealMiseLock(),
      "package.json": JSON.stringify(bunSupportFloor("1.4.6")),
    });
    const findings = await checkToolchain({
      root: dir,
      mise: fakeMiseAdapter(),
      includeWorkflows: false,
      activeBunVersion: "1.4.6",
    });
    expect(findings.some((finding) => finding.id === "D6")).toBe(true);
  });
});
