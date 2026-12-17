import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkToolchain,
  readBunSupportFloor,
  readToolchain,
  verifyToolchain,
} from "../../../scripts/check-toolchain.ts";
import {
  boundTimeoutMilliseconds,
  createMiseAdapter,
  decodeBoundedText,
} from "../../../scripts/mise-adapter.ts";
import { doctor } from "../../../src/doctor/doctor.ts";
import { bunSupportFloor } from "../../support/bun-pin.ts";
import {
  fakeMiseAdapter,
  loadMiseContractRecording,
  miseVersionLiteral,
  readRealMiseLock,
  readRealMiseToml,
  writeFixtureFiles,
} from "../../support/mise-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const folders: string[] = [];

afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

function makeDir(prefix: string): string {
  const dir = testFolder(prefix);
  folders.push(dir);
  return dir;
}

describe("Part 4: mise-adapter subprocess hygiene and whichBun surfacing", () => {
  test("decodeBoundedText trims UTF-8 continuation bytes cleanly across boundary", () => {
    const emoji = new TextEncoder().encode("ab😀cd");
    expect(decodeBoundedText(emoji, 3)).toBe("ab");
    expect(decodeBoundedText(emoji, 4)).toBe("ab");
    expect(decodeBoundedText(emoji, 5)).toBe("ab");
    expect(decodeBoundedText(emoji, 6)).toBe("ab😀");
    expect(decodeBoundedText(emoji, 3)).not.toContain("\uFFFD");
  });

  test("boundTimeoutMilliseconds clamps into [1, 2_147_483_647]", () => {
    expect(boundTimeoutMilliseconds(undefined, 10_000)).toBe(10_000);
    expect(boundTimeoutMilliseconds(Number.NaN, 10_000)).toBe(10_000);
    expect(boundTimeoutMilliseconds(0, 10_000)).toBe(1);
    expect(boundTimeoutMilliseconds(-500, 10_000)).toBe(1);
    expect(boundTimeoutMilliseconds(150.9, 10_000)).toBe(150);
    expect(boundTimeoutMilliseconds(3_000_000_000, 10_000)).toBe(2_147_483_647);
  });

  test("whichBun and bunVersionAt reject exit-0 blank stdout with empty-output", () => {
    const dir = makeDir("mise-blank-stdout-");
    const fakeMise = join(dir, "mise");
    const fakeBun = join(dir, "bun");
    writeFileSync(fakeMise, "#!/bin/sh\nprintf '   \\n'\nexit 0\n");
    writeFileSync(fakeBun, "#!/bin/sh\nprintf '\\n'\nexit 0\n");
    chmodSync(fakeMise, 0o755);
    chmodSync(fakeBun, 0o755);

    const adapter = createMiseAdapter();
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` };
    expect(adapter.whichBun({ cwd: dir, env })).toEqual({
      kind: "empty-output",
      command: "mise which bun",
    });
    expect(adapter.bunVersionAt(fakeBun, { cwd: dir, env })).toEqual({
      kind: "empty-output",
      command: `${fakeBun} --version`,
    });
  });

  test("signaled probe preserves signalCode on exited result", () => {
    const dir = makeDir("mise-signaled-");
    const fakeMise = join(dir, "mise");
    writeFileSync(fakeMise, "#!/bin/sh\nkill -TERM $$\n");
    chmodSync(fakeMise, 0o755);

    const env = { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` };
    const result = createMiseAdapter().version({ cwd: dir, env });
    expect(result.kind).toBe("exited");
    if (result.kind === "exited") {
      expect(result.signalCode).toBe("SIGTERM");
      expect(result.stderrFirstLine).toContain("SIGTERM");
    }
  });

  test("verifyToolchain, checkToolchain, and doctor surface non-ok whichBun failures with Repair", async () => {
    const recording = loadMiseContractRecording();
    const config = readToolchain({ miseToml: readRealMiseToml() });
    const findings = verifyToolchain({
      config,
      lockfileExists: true,
      lockfileContent: readRealMiseLock(),
      miseVersion: { kind: "ok", version: miseVersionLiteral("2026.12.4") },
      lockCheck: { kind: "ok", entries: recording.locks.good },
      workflows: [],
      supportFloor: readBunSupportFloor(bunSupportFloor("1.4.5")),
      activeBunVersion: "1.4.5",
      miseBun: { kind: "empty-output", command: "mise which bun" },
    });
    expect(findings.map((finding) => finding.id)).toEqual(["D3"]);
    expect(findings[0]?.detail).toContain(
      "exited 0 without printing a Bun path",
    );
    expect(findings[0]?.detail).toContain("Repair: run mise install --locked");

    const dir = makeDir("which-bun-surface-");
    writeFixtureFiles(dir, {
      "mise.toml": readRealMiseToml(),
      "mise.lock": readRealMiseLock(),
      "package.json": JSON.stringify(bunSupportFloor("1.4.5")),
    });
    const mise = fakeMiseAdapter({
      whichBun: {
        kind: "exited",
        exitCode: 1,
        stderrFirstLine: "not installed",
      },
    });
    const checkFindings = await checkToolchain({
      root: dir,
      mise,
      includeWorkflows: false,
      includeVersionDrift: false,
      activeBunVersion: "1.4.5",
    });
    expect(checkFindings.map((finding) => finding.id)).toEqual(["D3"]);
    expect(checkFindings[0]?.detail).toContain("mise which bun exited 1");
    expect(checkFindings[0]?.detail).toContain("Repair:");

    const doctorReport = await doctor(
      dir,
      () =>
        Promise.resolve({ ok: true, exitCode: 0, stdout: "{}", stderr: "" }),
      { environment: {} },
      { mise, activeBunVersion: "1.4.5" },
    );
    expect(doctorReport.results[0]?.status).toBe("WARN");
    expect(doctorReport.results[0]?.detail).toContain(
      "mise which bun exited 1",
    );
    expect(doctorReport.results[0]?.detail).toContain("Repair:");
  });
});
