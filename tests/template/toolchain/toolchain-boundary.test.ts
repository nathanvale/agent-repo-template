import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type BunVersion,
  checkToolchain,
  checkWorkflowFiles,
  isBunSupportFloor,
  isBunVersion,
  judgeBunSupportFloor,
  parseBunSupportRange,
  readBunSupportFloor,
} from "../../../scripts/check-toolchain.ts";
import { LOCK_COMMAND } from "../../../scripts/mise-adapter.ts";
import {
  checkBunfigs,
  checkBunVersionDrift,
  loadWorkflowFiles,
  readBoundedUtf8,
} from "../../../scripts/toolchain-workflows.ts";
import { doctor } from "../../../src/doctor/doctor.ts";
import { bunSupportFloor } from "../../support/bun-pin.ts";
import {
  fakeMiseAdapter,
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

function requirePin(value: string): BunVersion {
  if (!isBunVersion(value)) throw new Error(`Expected BunVersion: ${value}`);
  return value;
}

describe("Part 1: strict SemVer 2.0.0 grammar and upper-bound enforcement", () => {
  test.each([
    ["leading zero major", "01.4.5"],
    ["leading zero minor", "1.04.5"],
    ["leading zero patch", "1.4.05"],
    ["leading zero numeric prerelease", "1.4.5-01"],
    ["trailing hyphen", "1.4.5-"],
    ["trailing plus", "1.4.5+"],
    ["trailing dot in prerelease", "1.4.5-rc."],
    ["trailing dot in build", "1.4.5+build."],
    ["empty prerelease segment", "1.4.5-rc..1"],
  ])("isBunVersion rejects %s (%s)", (_label, raw) => {
    expect(isBunVersion(raw)).toBe(false);
  });

  test.each([
    ["zero major", "0.0.1"],
    ["standard", "1.4.5"],
    ["zero prerelease id", "1.4.5-0"],
    ["alphanumeric leading zero prerelease", "1.4.5-0a"],
    ["prerelease", "2.0.0-rc.1"],
    ["build metadata", "1.4.5+sha512.abc"],
  ])("isBunVersion accepts %s (%s)", (_label, raw) => {
    expect(isBunVersion(raw)).toBe(true);
  });

  test.each([
    ["leading zero upper bound", ">=1.4.5 <02.0.0"],
    ["leading zero lower bound", ">=01.4.5 <2.0.0"],
    ["trailing hyphen lower bound", ">=1.4.5- <2.0.0"],
    ["trailing plus lower bound", ">=1.4.5+ <2.0.0"],
    ["non-adjacent upper major", ">=1.4.5 <3.0.0"],
  ])("parseBunSupportRange rejects %s (%s)", (_label, raw) => {
    expect(parseBunSupportRange(raw)).toBeUndefined();
    expect(isBunSupportFloor(raw)).toBe(false);
  });

  test("parseBunSupportRange parses two-bound range once with clean minVersion", () => {
    const parsed = parseBunSupportRange(">=1.4.5+sha512.abc <2.0.0");
    expect(parsed).toEqual({
      minVersion: requirePin("1.4.5"),
      upperMajor: 2,
    });
  });

  test.each([
    ["upper major release 2.0.0", "2.0.0"],
    ["upper major prerelease 2.0.0-rc.1", "2.0.0-rc.1"],
  ])("active Bun %s fails D4 against >=1.4.5 <2.0.0", (_label, active) => {
    const findings = judgeBunSupportFloor({
      floorResult: readBunSupportFloor(bunSupportFloor("1.4.5")),
      pin: requirePin("1.4.5"),
      activeVersion: active,
    });
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D4", "FAIL"],
    ]);
    expect(findings[0]?.detail).toContain(active);
    expect(findings[0]?.detail).toContain("Repair: run mise install --locked.");
  });

  test.each([
    ["upper major release 2.0.0", "2.0.0"],
    ["upper major prerelease 2.0.0-rc.1", "2.0.0-rc.1"],
  ])("mise.toml pin %s fails D6 against >=1.4.5 <2.0.0", (_label, rawPin) => {
    const findings = judgeBunSupportFloor({
      floorResult: readBunSupportFloor(bunSupportFloor("1.4.5")),
      pin: requirePin(rawPin),
      activeVersion: "1.4.5",
    });
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D6", "FAIL"],
    ]);
    expect(findings[0]?.detail).toContain(rawPin);
    expect(findings[0]?.detail).toContain("Repair:");
  });
});

describe("Part 2: readBoundedUtf8, v? drift patterns, and missing scan root", () => {
  test("readBoundedUtf8 handles valid text, exact limit, overflow, binary, symlink, directory, and invalid UTF-8", () => {
    const dir = makeDir("bounded-utf8-");
    const textFile = join(dir, "ok.txt");
    const exactFile = join(dir, "exact.txt");
    const overflowFile = join(dir, "over.txt");
    const binaryFile = join(dir, "bin.dat");
    const badUtf8File = join(dir, "bad-utf8.txt");
    const linkFile = join(dir, "link.txt");
    const subDir = join(dir, "nested");

    writeFileSync(textFile, "hello café\n", "utf8");
    writeFileSync(exactFile, "12345678", "utf8");
    writeFileSync(overflowFile, "123456789", "utf8");
    writeFileSync(binaryFile, new Uint8Array([0x41, 0x00, 0x42]));
    writeFileSync(badUtf8File, new Uint8Array([0xff, 0xfe, 0x41]));
    symlinkSync(textFile, linkFile);
    mkdirSync(subDir);

    expect(readBoundedUtf8(textFile, 64)).toEqual({
      kind: "text",
      content: "hello café\n",
    });
    expect(readBoundedUtf8(exactFile, 8)).toEqual({
      kind: "text",
      content: "12345678",
    });
    expect(readBoundedUtf8(overflowFile, 8)).toEqual({
      kind: "too-large",
      size: 9,
    });
    expect(readBoundedUtf8(binaryFile, 64)).toEqual({ kind: "binary" });
    expect(readBoundedUtf8(subDir, 64)).toEqual({ kind: "directory" });
    expect(readBoundedUtf8(linkFile, 64).kind).toBe("unreadable");
    expect(readBoundedUtf8(badUtf8File, 64).kind).toBe("unreadable");
  });

  test("loadWorkflowFiles and checkBunfigs fail closed on invalid UTF-8 and symlinks", async () => {
    const dir = makeDir("bounded-loaders-");
    const target = join(dir, "real.yml");
    writeFileSync(target, "jobs: {}\n", "utf8");
    mkdirSync(join(dir, ".github/workflows"), { recursive: true });
    symlinkSync(target, join(dir, ".github/workflows/link.yml"));
    writeFileSync(join(dir, "bunfig.toml"), new Uint8Array([0xff, 0xfe]));

    const workflows = await loadWorkflowFiles(dir);
    expect(workflows).toHaveLength(1);
    expect(workflows[0]?.readError).toBeDefined();
    const workflowFindings = checkWorkflowFiles(
      workflows,
      miseVersionLiteral("2026.12.4"),
    );
    expect(workflowFindings.map((finding) => finding.id)).toEqual(["D27"]);

    const bunfigFindings = await checkBunfigs(dir);
    expect(bunfigFindings.map((finding) => finding.id)).toEqual(["D26"]);
  });

  test.each([
    ["bun@v", "docs/a.md", "run bun@v1.4.4\n"],
    ["oven/bun:v", "docs/b.md", "FROM oven/bun:v1.4.4\n"],
    ["bun v", "docs/c.md", "Install bun v1.4.4\n"],
    ["bun-version: v", "docs/d.md", "bun-version: v1.4.4\n"],
    ["MISE_BUN_VERSION=v", "docs/e.md", "MISE_BUN_VERSION=v1.4.4\n"],
    ['bun = "v..."', "docs/f.md", 'bun = "v1.4.4"\n'],
  ])("checkBunVersionDrift catches %s prefix", async (_label, path, text) => {
    const dir = makeDir("drift-v-prefix-");
    writeFixtureFiles(dir, { [path]: text });
    const findings = await checkBunVersionDrift({ root: dir });
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D11", "FAIL"],
    ]);
    expect(findings[0]?.detail).toContain("1.4.4");
  });

  test("checkBunVersionDrift fails closed with D11 when scan root does not exist", async () => {
    const missing = join(makeDir("drift-missing-"), "does-not-exist");
    const findings = await checkBunVersionDrift({ root: missing });
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D11", "FAIL"],
    ]);
    expect(findings[0]?.detail).toContain(missing);
    expect(findings[0]?.detail).toContain("Repair:");
  });
});

describe("Part 3: D27 YAML boundary and unreadable optional files", () => {
  const minVersion = miseVersionLiteral("2026.12.4");

  test("malformed YAML alone emits D27 FAIL with literal YAML Repair and suppresses cascading D12", () => {
    const findings = checkWorkflowFiles(
      [{ file: ".github/workflows/broken.yml", content: "jobs:\n  a: [\n" }],
      minVersion,
    );
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D27", "FAIL"],
    ]);
    expect(findings[0]?.detail).toContain(".github/workflows/broken.yml");
    expect(findings[0]?.detail).toContain(
      "Repair: fix the YAML syntax in the named workflow or action file so its root value is a mapping.",
    );
  });

  test("non-record YAML emits D27 and suppresses cascading D12 when no valid workflow remains", () => {
    const findings = checkWorkflowFiles(
      [
        {
          file: ".github/workflows/list.yml",
          content: "- just\n- a\n- list\n",
        },
      ],
      minVersion,
    );
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D27", "FAIL"],
    ]);
    expect(findings[0]?.detail).toContain("root value must be a YAML mapping");
  });

  test("malformed YAML alongside a valid workflow without mise-action emits both D27 and D12", () => {
    const findings = checkWorkflowFiles(
      [
        { file: ".github/workflows/broken.yml", content: "jobs:\n  a: [\n" },
        {
          file: ".github/workflows/other.yml",
          content:
            "jobs:\n  lint:\n    steps:\n      - uses: actions/checkout@v4\n",
        },
      ],
      minVersion,
    );
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D27", "FAIL"],
      ["D12", "FAIL"],
    ]);
  });

  test("D15 accepts generic setup failure with LOCK_COMMAND and rejects missing LOCK_COMMAND", () => {
    const valid = checkWorkflowFiles(
      [
        {
          file: ".github/workflows/ci.yml",
          content: [
            "jobs:",
            "  check:",
            "    steps:",
            "      - id: mise-install",
            "        uses: jdx/mise-action@v5",
            "        with:",
            '          version: "2026.12.4"',
            "          cache: false",
            "      - if: failure() && steps.mise-install.outcome == 'failure'",
            "        run: |",
            `          echo "D15: mise setup failed. If lock drifted, run: ${LOCK_COMMAND}"`,
          ].join("\n"),
        },
      ],
      minVersion,
    );
    expect(valid).toEqual([]);

    const missingLockCommand = checkWorkflowFiles(
      [
        {
          file: ".github/workflows/ci.yml",
          content: [
            "jobs:",
            "  check:",
            "    steps:",
            "      - id: mise-install",
            "        uses: jdx/mise-action@v5",
            "        with:",
            '          version: "2026.12.4"',
            "          cache: false",
            "      - if: failure() && steps.mise-install.outcome == 'failure'",
            "        run: |",
            '          echo "D15: mise setup failed without lock command"',
          ].join("\n"),
        },
      ],
      minVersion,
    );
    expect(
      missingLockCommand.map((finding) => [finding.id, finding.severity]),
    ).toEqual([["D15", "FAIL"]]);
  });

  test("a folder at package.json and mise.toml is reported as not a regular file with the permission and file-type Repair, without D6 devEngines text", async () => {
    const dir = makeDir("unreadable-eisdir-");
    writeFixtureFiles(dir, {
      "mise.toml": readRealMiseToml(),
      "mise.lock": readRealMiseLock(),
    });
    mkdirSync(join(dir, "package.json"));

    const findings = await checkToolchain({
      root: dir,
      mise: fakeMiseAdapter(),
      includeWorkflows: false,
      includeVersionDrift: false,
    });
    const pkgFinding = findings.find((finding) => finding.id === "D6");
    expect(pkgFinding?.severity).toBe("FAIL");
    expect(pkgFinding?.detail).toContain(
      "package.json could not be read (not a regular file)",
    );
    expect(pkgFinding?.detail).toContain(
      "Repair: make package.json a readable regular file (check its permissions and file type), then rerun.",
    );
    expect(pkgFinding?.detail).not.toContain("devEngines.packageManager");

    const miseDir = makeDir("unreadable-mise-eisdir-");
    mkdirSync(join(miseDir, "mise.toml"));
    const miseFindings = await checkToolchain({
      root: miseDir,
      mise: fakeMiseAdapter(),
      includeWorkflows: false,
      includeVersionDrift: false,
    });
    expect(miseFindings[0]?.id).toBe("D23");
    expect(miseFindings[0]?.detail).toContain("mise.toml could not be read");
    expect(miseFindings[0]?.detail).toContain(
      "Repair: make mise.toml a readable regular file (check its permissions and file type), then rerun.",
    );
  });

  async function withUnreadablePackageJson(
    run: (dir: string) => Promise<void>,
  ): Promise<void> {
    if (typeof process.getuid === "function" && process.getuid() === 0) return;
    const dir = makeDir("unreadable-eacces-");
    writeFixtureFiles(dir, {
      "mise.toml": readRealMiseToml(),
      "mise.lock": readRealMiseLock(),
      "package.json": JSON.stringify(bunSupportFloor("1.4.5")),
    });
    const pkgPath = join(dir, "package.json");
    chmodSync(pkgPath, 0o000);
    try {
      await run(dir);
    } finally {
      chmodSync(pkgPath, 0o644);
    }
  }

  test("EACCES on package.json reports permission/file-type Repair in checkToolchain", async () => {
    await withUnreadablePackageJson(async (dir) => {
      const findings = await checkToolchain({
        root: dir,
        mise: fakeMiseAdapter(),
        includeWorkflows: false,
        includeVersionDrift: false,
      });
      const detail =
        findings.find((finding) => finding.id === "D6")?.detail ?? "";
      expect(detail).toContain("package.json could not be read");
      expect(detail).toContain("check its permissions and file type");
      expect(detail).not.toContain("devEngines.packageManager");
    });
  });

  test("EACCES on package.json reports permission/file-type Repair in doctor", async () => {
    await withUnreadablePackageJson(async (dir) => {
      const report = await doctor(
        dir,
        () =>
          Promise.resolve({ ok: true, exitCode: 0, stdout: "{}", stderr: "" }),
        { environment: {} },
        { mise: fakeMiseAdapter() },
      );
      const first = report.results[0];
      expect(first?.status).toBe("FAIL");
      expect(first?.detail).toContain("package.json could not be read");
      expect(first?.detail).not.toContain("devEngines.packageManager");
    });
  });
});
