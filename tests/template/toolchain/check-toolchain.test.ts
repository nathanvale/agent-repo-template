import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import {
  checkToolchain,
  checkWorkflowFiles,
  isBunVersion,
  readBunSupportFloor,
  readToolchain,
  TOOLCHAIN_DIAGNOSTICS,
  type ToolchainDiagnosticId,
  type ToolchainFinding,
  type ToolchainInput,
  verifyToolchain,
  type WorkflowFile,
} from "../../../scripts/check-toolchain.ts";
import { toolchainFinding } from "../../../scripts/toolchain-diagnostics.ts";
import { bunPin, bunSupportFloor } from "../../support/bun-pin.ts";
import {
  fakeMiseAdapter,
  loadMiseContractRecording,
  miseTomlWithBun,
  miseVersionLiteral,
  readRealMiseLock,
  readRealMiseToml,
  writeFixtureFiles,
} from "../../support/mise-fixture.ts";
import { checkBunfigFiles } from "../../../scripts/toolchain-workflows.ts";
import { testFolder } from "../../support/test-folder.ts";

const folders: string[] = [];

afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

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

function baseFacts(overrides: Partial<ToolchainInput> = {}): ToolchainInput {
  const recording = loadMiseContractRecording();
  const config = readToolchain({ miseToml: readRealMiseToml() });
  return {
    config,
    lockfileExists: true,
    lockfileContent: readRealMiseLock(),
    miseVersion: { kind: "ok", version: miseVersionLiteral("2026.12.4") },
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
    D3: () =>
      verifyToolchain(
        baseFacts({
          supportFloor: readBunSupportFloor(bunSupportFloor("1.4.5")),
          activeBunVersion: "1.4.5",
          activeBunPath: "/fake/other-bun",
          miseBunPath: "/fake/mise-bun",
        }),
      ),
    D4: () =>
      verifyToolchain(
        baseFacts({
          supportFloor: readBunSupportFloor(bunSupportFloor("1.4.5")),
          activeBunVersion: "1.4.4",
        }),
      ),
    D5: () =>
      verifyToolchain(
        baseFacts({
          supportFloor: readBunSupportFloor(bunSupportFloor("1.4.5")),
          activeBunVersion: "1.5.0",
        }),
      ),
    D6: () =>
      verifyToolchain(
        baseFacts({
          supportFloor: readBunSupportFloor(bunPin("1.4.5")),
          activeBunVersion: "1.4.5",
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
    D11: () => [
      toolchainFinding(
        "D11",
        "docs/guide.md:2 names Bun 1.4.4 outside mise.toml, mise.lock, the Support floor, and the fixture allowlist.",
      ),
    ],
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
                '          version: "2026.12.4"',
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
    D26: () => checkBunfigFiles([{ file: "bunfig.toml", content: "[test]\n" }]),
    D27: () =>
      verifyToolchain(
        baseFacts({
          workflows: [
            {
              file: ".github/workflows/ci.yml",
              content: "jobs:\n  check: [unterminated\n",
            },
          ],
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

  const expectedCauses: Readonly<Record<ToolchainDiagnosticId, string>> = {
    D1: "mise is not installed on PATH",
    D2: "found mise 2026.9.0, required at least 2026.12.4",
    D3: "outside mise",
    D4: "below Support floor >=1.4.5",
    D5: "above pinned Bun 1.4.5",
    D6: 'package.json devEngines.packageManager.version is "1.4.5"',
    D7: "mise.lock is missing",
    D8: "mise.lock does not lock bun@",
    D9: "mise.lock lacks a checksum for bun@1.4.5 on macos-arm64",
    D10: "mise.toml declares [env], which requires mise trust",
    D11: "docs/guide.md:2 names Bun 1.4.4",
    D12: "uses oven-sh/setup-bun@v2",
    D15: "has no id for its D15 failure step",
    D21: 'mise.toml declares unexpected tool "jq"',
    D22: 'mise.toml bun value "latest" is not an exact x.y.z version',
    D23: "mise.toml is not valid TOML",
    D24: 'mise --version output "garbage output" cannot be read as a version',
    D25: "mise --version timed out after 100 ms",
    D26: "bunfig.toml does not set top-level env = false",
    D27: ".github/workflows/ci.yml is not valid YAML",
  };

  test("every row in TOOLCHAIN_DIAGNOSTICS has a case asserting id, cause, severity, and Repair", () => {
    const ids = Object.keys(TOOLCHAIN_DIAGNOSTICS) as ToolchainDiagnosticId[];
    expect(ids.toSorted()).toEqual([
      "D1",
      "D10",
      "D11",
      "D12",
      "D15",
      "D2",
      "D21",
      "D22",
      "D23",
      "D24",
      "D25",
      "D26",
      "D27",
      "D3",
      "D4",
      "D5",
      "D6",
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
      expect(matched?.detail).toContain(expectedCauses[id]);
      expect(matched?.detail).toContain(`Repair: ${spec.repair}`);
    }
  });
});

describe("one case per condition (D10, D12, D15, D21, D22)", () => {
  const realToml = readRealMiseToml();
  const minVersion = miseVersionLiteral("2026.12.4");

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
      { miseToml: 'min_version = "2026.12.4"\n\n[tools]\n' },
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
      "jobs:\n  check:\n    steps:\n      - uses: oven-sh/setup-bun@v2\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          version: \"2026.12.4\"\n          cache: false\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 mise lock bun --platform linux-x64,linux-arm64,macos-arm64'\n",
    ],
    [
      "bun-version input",
      "jobs:\n  check:\n    steps:\n      - uses: jdx/mise-action@v5\n        id: mise-install\n        with:\n          version: \"2026.12.4\"\n          cache: false\n          bun-version: 1.4.5\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 mise lock bun --platform linux-x64,linux-arm64,macos-arm64'\n",
    ],
    [
      "bun-version-file input",
      "jobs:\n  check:\n    steps:\n      - uses: jdx/mise-action@v5\n        id: mise-install\n        with:\n          version: \"2026.12.4\"\n          cache: false\n          bun-version-file: .bun-version\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 mise lock bun --platform linux-x64,linux-arm64,macos-arm64'\n",
    ],
    [
      "wrong mise-action major tag",
      "jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v4\n        with:\n          version: \"2026.12.4\"\n          cache: false\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 mise lock bun --platform linux-x64,linux-arm64,macos-arm64'\n",
    ],
    [
      "unpinned mise-action version",
      "jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          cache: false\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 mise lock bun --platform linux-x64,linux-arm64,macos-arm64'\n",
    ],
    [
      "mise-action version unequal to min_version",
      "jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          version: \"2026.11.9\"\n          cache: false\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 mise lock bun --platform linux-x64,linux-arm64,macos-arm64'\n",
    ],
    [
      "cache not false",
      "jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          version: \"2026.12.4\"\n          cache: true\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo 'D15 mise lock bun --platform linux-x64,linux-arm64,macos-arm64'\n",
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
      'jobs:\n  check:\n    steps:\n      - uses: jdx/mise-action@v5\n        with:\n          version: "2026.12.4"\n          cache: false\n',
    ],
    [
      "missing failure step after mise-action",
      'jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          version: "2026.12.4"\n          cache: false\n      - run: bun install --frozen-lockfile\n',
    ],
    [
      "failure step missing D15 message",
      "jobs:\n  check:\n    steps:\n      - id: mise-install\n        uses: jdx/mise-action@v5\n        with:\n          version: \"2026.12.4\"\n          cache: false\n      - if: failure() && steps.mise-install.outcome == 'failure'\n        run: echo failed\n",
    ],
  ])("D15 fails alone for %s", (_label, content) => {
    const findings = checkWorkflowFiles(
      [{ file: ".github/workflows/ci.yml", content }],
      minVersion,
    );
    expect(findings.map((finding) => finding.id)).toEqual(["D15"]);
  });

  test("D9 fails naming macos-arm64 when mise.lock lacks the macos-arm64 url line", async () => {
    const dir = testFolder("check-toolchain-url-");
    folders.push(dir);
    const lockWithoutMacosUrl = readRealMiseLock().replace(
      /(\[tools\.bun\."platforms\.macos-arm64"\][\s\S]*?)url = .*\n?/,
      "$1",
    );
    expect(lockWithoutMacosUrl).not.toBe(readRealMiseLock());
    writeFixtureFiles(dir, {
      "mise.toml": readRealMiseToml(),
      "mise.lock": lockWithoutMacosUrl,
    });
    const findings = await checkToolchain({
      root: dir,
      mise: fakeMiseAdapter(),
      includeWorkflows: false,
      includeSupportFloor: false,
    });
    expect(findings.map((finding) => finding.id)).toEqual(["D9"]);
    expect(findings[0]?.detail).toContain("macos-arm64");
    expect(isBunVersion("1.4.5")).toBe(true);
    expect(isBunVersion("latest")).toBe(false);
  });
});
