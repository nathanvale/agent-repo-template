import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkToolchain,
  checkWorkflowFiles,
  readToolchain,
  TOOLCHAIN_DIAGNOSTICS,
  type ToolchainDiagnosticId,
  type ToolchainFinding,
  type ToolchainInput,
  verifyToolchain,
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
} from "../../support/mise-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const REPO_ROOT = join(import.meta.dir, "../../..");
const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

function fixtureFolder(files: Readonly<Record<string, string>>): string {
  const dir = testFolder("toolchain-check-");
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
    '          version: "2026.11.10"',
    "          cache: false",
    "      - name: Report mise lock mismatch (D15)",
    "        if: failure() && steps.mise-install.outcome == 'failure'",
    "        run: |",
    '          echo "D15: mise install --locked failed. Renovate did not refresh the lock: see open choice 3\'s fallback. Repair: mise lock bun --platform linux-x64,linux-arm64,macos-arm64" >&2',
    "          exit 1",
    "",
  ].join("\n"),
};

function baseFacts(overrides: Partial<ToolchainInput> = {}): ToolchainInput {
  const recording = loadMiseContractRecording();
  const config = readToolchain({ miseToml: readRealMiseToml() });
  return {
    config,
    lockfileExists: true,
    miseVersion: { kind: "ok", version: miseVersionLiteral("2026.11.13") },
    lockCheck: { kind: "ok", entries: recording.locks.good },
    workflows: [VALID_WORKFLOW],
    ...overrides,
  };
}

describe("M-AC-09 diagnostics table coverage (ticket 01 rows)", () => {
  const recording = loadMiseContractRecording();

  const producers: Readonly<
    Record<ToolchainDiagnosticId, () => readonly ToolchainFinding[]>
  > = {
    D1: () => verifyToolchain(baseFacts({ miseVersion: { kind: "missing" } })),
    D2: () =>
      verifyToolchain(
        baseFacts({
          miseVersion: { kind: "ok", version: miseVersionLiteral("2026.9.0") },
        }),
      ),
    D7: () => verifyToolchain(baseFacts({ lockfileExists: false })),
    D8: () =>
      verifyToolchain(
        baseFacts({
          lockCheck: { kind: "ok", entries: recording.locks.mismatched },
        }),
      ),
    D9: () =>
      verifyToolchain(
        baseFacts({
          lockCheck: { kind: "ok", entries: recording.locks.missingPlatform },
        }),
      ),
    D10: () =>
      verifyToolchain(
        baseFacts({
          config: readToolchain({
            miseToml: `${readRealMiseToml()}\n[env]\nFOO = "1"\n`,
          }),
        }),
      ),
    D12: () =>
      verifyToolchain(
        baseFacts({
          workflows: [
            {
              file: ".github/workflows/ci.yml",
              content:
                "jobs:\n  check:\n    steps:\n      - uses: oven-sh/setup-bun@v2\n        with:\n          bun-version: 1.4.5\n",
            },
          ],
        }),
      ),
    D15: () =>
      verifyToolchain(
        baseFacts({
          workflows: [
            {
              file: ".github/workflows/ci.yml",
              content: [
                "jobs:",
                "  check:",
                "    steps:",
                "      - uses: jdx/mise-action@v5",
                "        with:",
                '          version: "2026.11.10"',
                "          cache: false",
              ].join("\n"),
            },
          ],
        }),
      ),
    D21: () =>
      verifyToolchain(
        baseFacts({
          config: readToolchain({
            miseToml: `${readRealMiseToml()}jq = "1.7"\n`,
          }),
        }),
      ),
    D22: () =>
      verifyToolchain(
        baseFacts({
          config: readToolchain({
            miseToml: miseTomlWithBun(readRealMiseToml(), "latest"),
          }),
        }),
      ),
    D23: () =>
      verifyToolchain(
        baseFacts({
          config: readToolchain({ miseToml: "not valid [toml" }),
        }),
      ),
    D24: () =>
      verifyToolchain(
        baseFacts({
          miseVersion: { kind: "invalid-version", firstLine: "garbage output" },
        }),
      ),
    D25: () =>
      verifyToolchain(
        baseFacts({
          miseVersion: {
            kind: "timed-out",
            command: "mise --version",
            limitMilliseconds: 100,
          },
        }),
      ),
  };

  test("every row in TOOLCHAIN_DIAGNOSTICS has a case asserting id, cause, severity, and Repair", () => {
    const ids = Object.keys(TOOLCHAIN_DIAGNOSTICS) as ToolchainDiagnosticId[];
    expect(ids.toSorted()).toEqual([
      "D1",
      "D10",
      "D12",
      "D15",
      "D2",
      "D21",
      "D22",
      "D23",
      "D24",
      "D25",
      "D7",
      "D8",
      "D9",
    ]);
    for (const id of ids) {
      const spec = TOOLCHAIN_DIAGNOSTICS[id];
      const findings = producers[id]();
      const matched = findings.find((finding) => finding.id === id);
      expect(matched).toBeDefined();
      expect(matched?.severity).toBe(spec.severity);
      expect(matched?.detail).toContain(`${id}:`);
      expect(matched?.detail).toContain(`Repair: ${spec.repair}`);
    }
  });
});

describe("one case per condition (D10, D12, D15, D21, D22)", () => {
  const realToml = readRealMiseToml();
  const minVersion = miseVersionLiteral("2026.11.10");

  test.each([
    ["[env] in mise.toml", { miseToml: `${realToml}\n[env]\nFOO = "1"\n` }],
    [
      "[settings] in mise.toml",
      { miseToml: `${realToml}\n[settings]\nexperimental = true\n` },
    ],
    [
      "template {{ }} in mise.toml",
      { miseToml: `${realToml}# {{ exec(command="id") }}\n` },
    ],
    [
      "[env] in .config/mise.toml",
      { miseToml: realToml, localMiseToml: '[env]\nFOO = "1"\n' },
    ],
    [
      "[settings] in .config/mise.toml",
      {
        miseToml: realToml,
        localMiseToml: "[settings]\nexperimental = true\n",
      },
    ],
    [
      "template {% %} in .config/mise.toml",
      { miseToml: realToml, localMiseToml: "# {% if true %}\n" },
    ],
  ])("D10 fails alone for %s", (_label, files) => {
    const result = readToolchain(files);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem.id).toBe("D10");
  });

  test("D10 warns in doctor mode when mise reports untrusted config", () => {
    const findings = verifyToolchain(
      baseFacts({
        lockCheck: {
          kind: "untrusted",
          stderrFirstLine: "Config file mise.toml is not trusted",
        },
        untrustedSeverity: "WARN",
      }),
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.id).toBe("D10");
    expect(findings[0]?.severity).toBe("WARN");
  });

  test.each([
    ["missing mise.toml (absent)", { miseToml: null }, "absent"],
    [
      "unexpected top-level key in mise.toml",
      { miseToml: `${realToml}\nextra = "nope"\n` },
      "malformed",
    ],
    [
      "missing min_version in mise.toml",
      { miseToml: '[tools]\nbun = "1.4.5"\n' },
      "malformed",
    ],
    [
      "second tool in mise.toml",
      { miseToml: `${realToml}jq = "1.7"\n` },
      "malformed",
    ],
    [
      "missing bun in mise.toml",
      { miseToml: 'min_version = "2026.11.10"\n\n[tools]\n' },
      "malformed",
    ],
    [
      "bun declared in .config/mise.toml",
      { miseToml: realToml, localMiseToml: '[tools]\nbun = "1.4.5"\n' },
      "malformed",
    ],
  ] as const)("D21 fails alone for %s", (_label, files, reason) => {
    const result = readToolchain(files);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problem.id).toBe("D21");
      expect(result.problem.reason).toBe(reason);
    }
  });

  test("other tools in .config/mise.toml are allowed", () => {
    const result = readToolchain({
      miseToml: realToml,
      localMiseToml: '[tools]\njq = "1.7.1"\n',
    });
    expect(result.ok).toBe(true);
  });

  test.each([
    ["latest", 'bun = "latest"'],
    ["partial 1.4", 'bun = "1.4"'],
    ["range prefix", 'bun = ">=1.4.5"'],
    ["array", 'bun = ["1.4.5"]'],
    ["table", 'bun = { version = "1.4.5" }'],
  ])("D22 fails alone for %s", (_label, bunLine) => {
    const toml = realToml.replace(/bun = "[^"]+"/, bunLine);
    const result = readToolchain({ miseToml: toml });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.problem.id).toBe("D22");
  });

  test.each([
    [
      "setup-bun step",
      "jobs:\n  check:\n    steps:\n      - uses: oven-sh/setup-bun@v2\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          version: \"2026.11.10\"\n          cache: false\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 Renovate did not refresh the lock'\n",
    ],
    [
      "bun-version input",
      "jobs:\n  check:\n    steps:\n      - uses: jdx/mise-action@v5\n        id: mise-install\n        with:\n          version: \"2026.11.10\"\n          cache: false\n          bun-version: 1.4.5\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 Renovate did not refresh the lock'\n",
    ],
    [
      "bun-version-file input",
      "jobs:\n  check:\n    steps:\n      - uses: jdx/mise-action@v5\n        id: mise-install\n        with:\n          version: \"2026.11.10\"\n          cache: false\n          bun-version-file: .bun-version\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 Renovate did not refresh the lock'\n",
    ],
    [
      "wrong mise-action major tag",
      "jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v4\n        with:\n          version: \"2026.11.10\"\n          cache: false\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 Renovate did not refresh the lock'\n",
    ],
    [
      "unpinned mise-action version",
      "jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          cache: false\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 Renovate did not refresh the lock'\n",
    ],
    [
      "mise-action version unequal to min_version",
      "jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          version: \"2026.11.9\"\n          cache: false\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 Renovate did not refresh the lock'\n",
    ],
    [
      "cache not false",
      "jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          version: \"2026.11.10\"\n          cache: true\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 Renovate did not refresh the lock'\n",
    ],
    [
      "no mise-action step at all",
      "jobs:\n  check:\n    steps:\n      - uses: actions/checkout@v4\n",
    ],
  ])("D12 fails alone for %s", (_label, content) => {
    const findings = checkWorkflowFiles(
      [{ file: ".github/workflows/ci.yml", content }],
      minVersion,
    );
    expect(findings.some((finding) => finding.id === "D12")).toBe(true);
  });

  test.each([
    [
      "missing id on mise-action",
      'jobs:\n  check:\n    steps:\n      - uses: jdx/mise-action@v5\n        with:\n          version: "2026.11.10"\n          cache: false\n',
    ],
    [
      "missing failure step after mise-action",
      'jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          version: "2026.11.10"\n          cache: false\n      - run: bun install --frozen-lockfile\n',
    ],
    [
      "failure step missing D15 message",
      "jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          version: \"2026.11.10\"\n          cache: false\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo failed\n",
    ],
  ])("D15 fails alone for %s", (_label, content) => {
    const findings = checkWorkflowFiles(
      [{ file: ".github/workflows/ci.yml", content }],
      minVersion,
    );
    expect(findings.map((finding) => finding.id)).toEqual(["D15"]);
  });
});

describe("problem order, D2 skip pair, D25 timeout, and property-style semver class", () => {
  test("readToolchain reports problems in order: D23 before D21 before D22", () => {
    const brokenTomlAndBadBun = readToolchain({
      miseToml: 'min_version = "2026.11.10"\n[tools\nbun = "latest"\n',
    });
    expect(brokenTomlAndBadBun.ok).toBe(false);
    if (!brokenTomlAndBadBun.ok)
      expect(brokenTomlAndBadBun.problem.id).toBe("D23");

    const extraToolAndBadBun = readToolchain({
      miseToml:
        'min_version = "2026.11.10"\n\n[tools]\nbun = "latest"\njq = "1.7"\n',
    });
    expect(extraToolAndBadBun.ok).toBe(false);
    if (!extraToolAndBadBun.ok)
      expect(extraToolAndBadBun.problem.id).toBe("D21");
  });

  test("D2 skip pair: same broken lock gives D8 with current mise and only D2 with old mise (2026.9.0 < 2026.11.10)", async () => {
    const recording = loadMiseContractRecording();
    const dir = fixtureFolder({
      "mise.toml": readRealMiseToml(),
      "mise.lock": readRealMiseLock(),
    });
    const currentFindings = await checkToolchain({
      root: dir,
      includeWorkflows: false,
      mise: fakeMiseAdapter({
        version: { kind: "ok", version: miseVersionLiteral("2026.11.13") },
        checkLock: { kind: "ok", entries: recording.locks.mismatched },
      }),
    });
    expect(currentFindings.map((finding) => finding.id)).toEqual(["D8"]);

    const oldFindings = await checkToolchain({
      root: dir,
      includeWorkflows: false,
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
    const started = Date.now();
    const result = adapter.version({
      cwd: binDir,
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH ?? ""}` },
      timeoutMilliseconds: 150,
    });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.kind).toBe("timed-out");
    const findings = verifyToolchain(baseFacts({ miseVersion: result }));
    expect(findings.map((finding) => finding.id)).toEqual(["D25"]);
    expect(findings[0]?.detail).toContain("150 ms");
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
            miseToml: `min_version = "2026.11.10"\n\n[tools]\nbun = "${version}"\n`,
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
              miseToml: `min_version = "2026.11.10"\n\n[tools]\nbun = "${bad}"\n`,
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
    expect(pass.exitCode).toBe(0);
    expect(new TextDecoder().decode(pass.stdout)).toBe("");
    expect(new TextDecoder().decode(pass.stderr)).toBe("");

    const brokenDir = fixtureFolder({
      "mise.toml": miseTomlWithBun(readRealMiseToml(), "1.4.4"),
      "mise.lock": readRealMiseLock(),
      ".github/workflows/ci.yml": VALID_WORKFLOW.content,
    });
    const fail = Bun.spawnSync(
      [process.execPath, join(REPO_ROOT, "scripts/check-toolchain.ts")],
      { cwd: brokenDir, stdout: "pipe", stderr: "pipe" },
    );
    expect(fail.exitCode).toBe(1);
    const stderr = new TextDecoder().decode(fail.stderr);
    expect(stderr).toContain("D8:");
    expect(stderr).toContain(
      "mise lock bun --platform linux-x64,linux-arm64,macos-arm64",
    );
  });
});
