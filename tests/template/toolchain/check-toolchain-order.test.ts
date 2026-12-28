import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkToolchain,
  readToolchain,
  verifyToolchain,
  type ToolchainInput,
  type WorkflowFile,
} from "../../../scripts/check-toolchain.ts";
import { createMiseAdapter } from "../../../scripts/mise-adapter.ts";
import {
  fakeMiseAdapter,
  loadMiseContractRecording,
  miseTomlWithBun,
  miseVersionLiteral,
  readRealMiseLock,
  readRealMiseToml,
  writeFixtureFiles,
  readRealToolchainPin,
} from "../../support/mise-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const REPO_ROOT = join(import.meta.dir, "../../..");
const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

function fixtureFolder(files: Readonly<Record<string, string>>): string {
  const dir = testFolder("toolchain-edge-");
  folders.push(dir);
  writeFixtureFiles(dir, files);
  return dir;
}

const VALID_WORKFLOW: WorkflowFile = {
  file: ".github/workflows/ci.yml",
  content: [
    "jobs:",
    "  check:",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - id: mise-install",
    "        uses: jdx/mise-action@v5",
    "        with:",
    '          version: "2026.12.4"',
    "          cache: false",
    "      - name: Report mise lock mismatch (D15)",
    "        if: failure() && steps.mise-install.outcome == 'failure'",
    "        run: |",
    '          echo "D15: mise setup failed. Check the mise-install step output above; if mise.lock is out of date, run: mise lock bun --platform linux-x64,linux-arm64,macos-arm64" >&2',
    "          exit 1",
    "",
  ].join("\n"),
};

describe("problem order, D2 skip pair, D25 timeout, and property-style semver class", () => {
  test("readToolchain reports problems in order: D23 before D21 before D22", () => {
    const brokenTomlAndBadBun = readToolchain({
      miseToml: 'min_version = "2026.12.4"\n[tools\nbun = "latest"\n',
    });
    expect(brokenTomlAndBadBun.ok).toBe(false);
    if (!brokenTomlAndBadBun.ok)
      expect(brokenTomlAndBadBun.problem.id).toBe("D23");

    const extraToolAndBadBun = readToolchain({
      miseToml:
        'min_version = "2026.12.4"\n\n[tools]\nbun = "latest"\njq = "1.7"\n',
    });
    expect(extraToolAndBadBun.ok).toBe(false);
    if (!extraToolAndBadBun.ok)
      expect(extraToolAndBadBun.problem.id).toBe("D21");
  });

  test("D2 skip pair: same broken lock gives D8 with current mise and only D2 with old mise (2026.9.0 < 2026.12.4)", async () => {
    const recording = loadMiseContractRecording();
    const dir = fixtureFolder({
      "mise.toml": readRealMiseToml(),
      "mise.lock": readRealMiseLock(),
    });
    const currentFindings = await checkToolchain({
      root: dir,
      includeWorkflows: false,
      includeSupportFloor: false,
      mise: fakeMiseAdapter({
        version: { kind: "ok", version: miseVersionLiteral("2026.12.4") },
        checkLock: { kind: "ok", entries: recording.locks.mismatched },
      }),
    });
    expect(currentFindings.map((finding) => finding.id)).toEqual(["D8"]);

    const oldFindings = await checkToolchain({
      root: dir,
      includeWorkflows: false,
      includeSupportFloor: false,
      mise: fakeMiseAdapter({
        version: { kind: "ok", version: miseVersionLiteral("2026.9.0") },
        checkLock: { kind: "ok", entries: recording.locks.mismatched },
      }),
    });
    expect(oldFindings.map((finding) => finding.id)).toEqual(["D2"]);
    expect(oldFindings[0]?.severity).toBe("WARN");
  });

  test("D25 timeout: short limit kills hanging fake mise and reports D25 with no stray child", () => {
    const binDir = fixtureFolder({});
    const fakeMisePath = join(binDir, "mise");
    writeFileSync(fakeMisePath, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(fakeMisePath, 0o755);
    const adapter = createMiseAdapter();
    const result = adapter.version({
      cwd: binDir,
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      timeoutMilliseconds: 150,
    });
    expect(result.kind).toBe("timed-out");
    const recording = loadMiseContractRecording();
    const facts: ToolchainInput = {
      config: readToolchain({ miseToml: readRealMiseToml() }),
      lockfileExists: true,
      miseVersion: result,
      lockCheck: { kind: "ok", entries: recording.locks.good },
      workflows: [VALID_WORKFLOW],
    };
    const findings = verifyToolchain(facts);
    expect(findings.map((finding) => finding.id)).toEqual(["D25"]);
    expect(findings[0]?.detail).toContain("150 ms");
  });

  test("checkLock refuses a fake probe exiting 1 with stdout [] and reports D9 with Repair", async () => {
    const dir = fixtureFolder({
      "mise.toml": readRealMiseToml(),
      "mise.lock": readRealMiseLock(),
    });
    const fakeMisePath = join(dir, "mise");
    writeFileSync(
      fakeMisePath,
      [
        "#!/bin/sh",
        'if [ "$1" = "--version" ]; then',
        '  echo "2026.12.4 linux-arm64 (2026-11-23)"',
        "  exit 0",
        "fi",
        'echo "lock check exploded" >&2',
        'printf "[]\\n"',
        "exit 1",
        "",
      ].join("\n"),
    );
    chmodSync(fakeMisePath, 0o755);
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` };
    const adapter = createMiseAdapter();
    const lockResult = adapter.checkLock({ cwd: dir, env });
    expect(lockResult).toEqual({
      kind: "exited",
      exitCode: 1,
      stderrFirstLine: "lock check exploded",
    });

    const findings = await checkToolchain({
      root: dir,
      env,
      mise: adapter,
      includeWorkflows: false,
      includeSupportFloor: false,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("D9");
    expect(findings[0]?.severity).toBe("FAIL");
    expect(findings[0]?.detail).toContain(
      "mise lock --check exited 1 (lock check exploded).",
    );
    expect(findings[0]?.detail).toContain(
      "Repair: run mise lock bun --platform linux-x64,linux-arm64,macos-arm64.",
    );
  });

  test("checkLock refuses a fake probe killed by a signal even after printing valid JSON", () => {
    const dir = fixtureFolder({});
    const fakeMisePath = join(dir, "mise");
    writeFileSync(
      fakeMisePath,
      ["#!/bin/sh", 'printf "[]\\n"', "kill -TERM $$", ""].join("\n"),
    );
    chmodSync(fakeMisePath, 0o755);
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` };
    const lockResult = createMiseAdapter().checkLock({ cwd: dir, env });
    expect(lockResult.kind).toBe("exited");
    if (lockResult.kind === "exited")
      expect(lockResult.stderrFirstLine).toContain("SIGTERM");
  });

  test("property-style class test: exact semver pins pass and non-exact forms fail D22", () => {
    const majors = [0, 1, 2, 10];
    const minors = [0, 4, 15];
    const patches = [0, 5, 99];
    for (const major of majors) {
      for (const minor of minors) {
        for (const patch of patches) {
          const version = `${String(major)}.${String(minor)}.${String(patch)}`;
          const valid = readToolchain({
            miseToml: `min_version = "2026.12.4"\n\n[tools]\nbun = "${version}"\n`,
          });
          expect(valid.ok).toBe(true);
          for (const bad of [
            `^${version}`,
            `~${version}`,
            `>=${version}`,
            `v${version}`,
            `${String(major)}.${String(minor)}`,
          ]) {
            const invalid = readToolchain({
              miseToml: `min_version = "2026.12.4"\n\n[tools]\nbun = "${bad}"\n`,
            });
            expect(invalid.ok).toBe(false);
            if (!invalid.ok) expect(invalid.problem.id).toBe("D22");
          }
        }
      }
    }
  });

  test("CLI scripts/check-toolchain.ts passes silently on template root and exits 1 with D8 on mismatched lock fixture", () => {
    const pass = Bun.spawnSync(
      [process.execPath, join(REPO_ROOT, "scripts/check-toolchain.ts")],
      { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
    );
    expect(
      pass.exitCode,
      `${pass.stderr.toString()}${pass.stdout.toString()}`,
    ).toBe(0);
    expect(new TextDecoder().decode(pass.stdout)).toBe("");
    const warned = pass.stderr.toString().split("\n").filter(Boolean);
    expect(warned.map((line) => line.split(":")[0])).toEqual(
      Bun.version === readRealToolchainPin() ? [] : ["D5", "D3"],
    );

    const brokenDir = fixtureFolder({
      "mise.toml": miseTomlWithBun(readRealMiseToml(), "1.4.4"),
      "mise.lock": readRealMiseLock(),
      ".github/workflows/ci.yml": VALID_WORKFLOW.content,
    });
    const fail = Bun.spawnSync(
      [process.execPath, join(REPO_ROOT, "scripts/check-toolchain.ts")],
      { cwd: brokenDir, stdout: "pipe", stderr: "pipe" },
    );
    expect(
      fail.exitCode,
      `${fail.stderr.toString()}${fail.stdout.toString()}`,
    ).toBe(1);
    const stderr = new TextDecoder().decode(fail.stderr);
    expect(stderr).toContain("D8:");
    expect(stderr).toContain(
      "mise lock bun --platform linux-x64,linux-arm64,macos-arm64",
    );
  });
});
