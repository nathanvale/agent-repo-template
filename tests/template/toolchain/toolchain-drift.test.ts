import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { checkBunVersionDrift } from "../../../scripts/toolchain-workflows.ts";
import { testFolder } from "../../support/test-folder.ts";

const folders: string[] = [];

afterAll(() => {
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

function writeFiles(root: string, files: Record<string, string | Uint8Array>) {
  for (const [relativePath, content] of Object.entries(files)) {
    const target = join(root, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
}

describe("Bun version drift scan (D11)", () => {
  test.each<[string, string, string, number]>([
    [
      "skill",
      ".agents/skills/demo/SKILL.md",
      "# Demo\nRun mise exec bun@1.4.4 -- bun test\n",
      2,
    ],
    ["doc", "docs/guide.md", "# Guide\n\nInstall Bun 1.4.4 first.\n", 3],
    [
      "workflow",
      ".github/workflows/extra.yml",
      "jobs:\n  build:\n    steps:\n      - run: mise exec bun@1.4.4 -- bun test\n",
      4,
    ],
    ["unlisted fixture", "tests/fixtures/unlisted.txt", 'bun = "1.4.4"\n', 1],
  ])(
    "planted stray Bun version in a %s fails D11 naming file and line",
    async (_kind, relativePath, content, expectedLine) => {
      const dir = testFolder("toolchain-drift-");
      folders.push(dir);
      writeFiles(dir, { [relativePath]: content });

      const findings = await checkBunVersionDrift({ root: dir });
      expect(findings.map((finding) => [finding.id, finding.severity])).toEqual(
        [["D11", "FAIL"]],
      );
      expect(findings[0]?.detail).toContain(
        `${relativePath}:${String(expectedLine)}`,
      );
      expect(findings[0]?.detail).toContain("1.4.4");
    },
  );

  test("listed fixture passes while non-Bun versions are ignored", async () => {
    const dir = testFolder("toolchain-drift-allowed-");
    folders.push(dir);
    writeFiles(dir, {
      "tests/fixtures/mise-contract/recording.json": '{"version":"bun@1.4.4"}',
      "tests/fixtures/custom.txt": "Bun 1.4.4\n",
      "docs/versions.md":
        "Uses TypeScript 7.1.1-rc, ESLint 10.15.0, Node 22.0.0, mise 2026.11.13.\n",
    });

    const findings = await checkBunVersionDrift({
      root: dir,
      allowedFixtures: ["tests/fixtures/custom.txt"],
    });
    expect(findings).toEqual([]);
  });

  test("binary files are skipped safely and oversize files fail D11", async () => {
    const dir = testFolder("toolchain-drift-caps-");
    folders.push(dir);
    writeFiles(dir, {
      "docs/image.bin": new Uint8Array([0x89, 0x50, 0x00, 0x62, 0x75, 0x6e]),
      "docs/large.md": "x".repeat(256),
    });

    const findings = await checkBunVersionDrift({
      root: dir,
      maxFileBytes: 128,
    });
    expect(findings.map((finding) => [finding.id, finding.severity])).toEqual([
      ["D11", "FAIL"],
    ]);
    expect(findings[0]?.detail).toContain("docs/large.md");
    expect(findings[0]?.detail).toContain("128");
  });

  test("unreadable file is reported as a D11 FAIL finding rather than silently skipped", async () => {
    if (typeof process.getuid === "function" && process.getuid() === 0) return;
    const dir = testFolder("toolchain-drift-unreadable-");
    folders.push(dir);
    const blocked = join(dir, "docs/unreadable.md");
    writeFiles(dir, { "docs/unreadable.md": "# Clean doc\n" });
    chmodSync(blocked, 0o000);
    try {
      const findings = await checkBunVersionDrift({ root: dir });
      expect(findings.map((finding) => [finding.id, finding.severity])).toEqual(
        [["D11", "FAIL"]],
      );
      expect(findings[0]?.detail).toContain(
        "Repair: make docs/unreadable.md a readable regular file",
      );
    } finally {
      chmodSync(blocked, 0o644);
    }
  });

  test.skipIf(typeof process.getuid === "function" && process.getuid() === 0)(
    "a file whose folder can be listed but not searched is refused as a file type that cannot be read, not as a symbolic link [skip: root searches any folder]",
    async () => {
      const dir = testFolder("toolchain-drift-unsearchable-");
      folders.push(dir);
      writeFiles(dir, { "docs/listed.md": "# Clean doc\n" });
      chmodSync(join(dir, "docs"), 0o600);
      try {
        expect(
          (await checkBunVersionDrift({ root: dir })).map(
            ({ id, severity, detail }) => [id, severity, detail],
          ),
        ).toEqual([
          [
            "D11",
            "FAIL",
            "D11: docs/listed.md could not be read (its file type cannot be read (EACCES)). Repair: make docs/listed.md a readable regular file (check its permissions and file type), then rerun.",
          ],
        ]);
      } finally {
        chmodSync(join(dir, "docs"), 0o700);
      }
    },
  );

  test("a tracked symbolic link to a folder inside the repository is skipped, while a link out of the repository or to nothing is refused with its cause", async () => {
    const dir = testFolder("toolchain-drift-links-");
    folders.push(dir);
    const outside = testFolder("toolchain-drift-outside-");
    folders.push(outside);
    writeFiles(dir, {
      "packages/deck-kit/skills/deck-design/SKILL.md": "# Deck design\n",
    });
    mkdirSync(join(dir, ".agents/skills"), { recursive: true });
    symlinkSync(
      "../../packages/deck-kit/skills/deck-design",
      join(dir, ".agents/skills/deck-design"),
    );
    expect(await checkBunVersionDrift({ root: dir })).toEqual([]);
    symlinkSync(outside, join(dir, ".agents/skills/elsewhere"));
    symlinkSync("missing", join(dir, ".agents/skills/gone"));
    symlinkSync("loop", join(dir, ".agents/skills/loop"));
    symlinkSync(
      "../../packages/deck-kit/skills/deck-design/SKILL.md/sub",
      join(dir, ".agents/skills/through-file"),
    );
    const details = (await checkBunVersionDrift({ root: dir })).map(
      ({ id, severity, detail }) => [id, severity, detail],
    );
    expect(details).toEqual([
      [
        "D11",
        "FAIL",
        "D11: .agents/skills/elsewhere could not be read (a symbolic link to a path outside the repository). Repair: make .agents/skills/elsewhere a readable regular file (check its permissions and file type), then rerun.",
      ],
      [
        "D11",
        "FAIL",
        "D11: .agents/skills/gone could not be read (a symbolic link whose target does not exist). Repair: make .agents/skills/gone a readable regular file (check its permissions and file type), then rerun.",
      ],
      [
        "D11",
        "FAIL",
        "D11: .agents/skills/loop could not be read (a symbolic link that loops). Repair: make .agents/skills/loop a readable regular file (check its permissions and file type), then rerun.",
      ],
      [
        "D11",
        "FAIL",
        "D11: .agents/skills/through-file could not be read (a symbolic link that cannot be resolved (ENOTDIR)). Repair: make .agents/skills/through-file a readable regular file (check its permissions and file type), then rerun.",
      ],
    ]);
  });
});
