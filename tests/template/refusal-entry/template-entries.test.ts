import { afterAll, expect, test } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { TEMPLATE_UPGRADE_FLOOR } from "../../../src/shared/recipe.ts";
import { REPOSITORY_CHECK_FILES } from "../../support/recipe-copies.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import { refusalLine } from "../../support/refusal-entry-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const root = join(import.meta.dir, "../../..");
const folders: string[] = [];

afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true });
});

function shippedScriptsCopy(prefix: string) {
  const folder = testFolder(prefix);
  folders.push(folder);
  const copies = new Map<string, string>([
    ...REPOSITORY_CHECK_FILES.map(
      (name) => [`scripts/${name}`, `scripts/${name}`] as const,
    ),
    [
      "generated-repository/scripts/refusal-entry.ts",
      "scripts/refusal-entry.ts",
    ],
    [
      "generated-repository/scripts/branch-changes.ts",
      "scripts/branch-changes.ts",
    ],
    ["generated-repository/scripts/bounded-git.ts", "scripts/bounded-git.ts"],
    ["generated-repository/scripts/strict-text.ts", "scripts/strict-text.ts"],
    [
      "generated-repository/scripts/generated-files.ts",
      "scripts/generated-files.ts",
    ],
  ]);
  for (const [from, into] of copies) {
    mkdirSync(dirname(join(folder, into)), { recursive: true });
    copyFileSync(join(root, from), join(folder, into));
  }
  symlinkSync(join(root, "node_modules"), join(folder, "node_modules"));
  return folder;
}

test(
  "src/toolchain/toolchain.ts prints its cause and a Repair when the manifest it reads is missing",
  async () => {
    const folder = testFolder("refusal-entry-toolchain-");
    folders.push(folder);
    const ran = await spawnBounded(
      [
        process.execPath,
        join(root, "src/toolchain/toolchain.ts"),
        join(folder, "package.json"),
      ],
      { cwd: folder },
    );
    expect(ran.exit, ran.stderr).toBe(1);
    expect(ran.stdout).toBe("");
    expect(ran.stderr).toMatch(refusalLine("toolchain"));
  },
  processWatchdog(1),
);

const inventoryRepair =
  "run bun src/cli-inventory/cli-inventory.ts <repository root> with the path of a readable repository, or run bun run admit:cli for the front-door check.";

test(
  "src/cli-inventory/cli-inventory.ts keeps its JSON refusal on standard output and names a Repair when no repository root is given",
  async () => {
    const ran = await spawnBounded(
      [process.execPath, join(root, "src/cli-inventory/cli-inventory.ts")],
      { cwd: root },
    );
    expect(ran.exit, ran.stderr).toBe(1);
    expect(ran.stderr).toBe("");
    expect(JSON.parse(ran.stdout)).toEqual({
      status: "refused",
      reason: "Pass the repository root to inventory its application CLIs.",
      repair: inventoryRepair,
    });
  },
  processWatchdog(1),
);

test(
  "src/cli-inventory/cli-inventory.ts names the reason and a Repair when a repository holds no application CLI",
  async () => {
    const folder = testFolder("refusal-entry-inventory-");
    folders.push(folder);
    const ran = await spawnBounded(
      [
        process.execPath,
        join(root, "src/cli-inventory/cli-inventory.ts"),
        folder,
      ],
      { cwd: folder },
    );
    expect(ran.exit, ran.stderr).toBe(1);
    expect(ran.stderr).toBe("");
    expect(JSON.parse(ran.stdout)).toEqual({
      status: "refused",
      entries: [],
      reason: "Found 0 application CLI entries (none).",
      repair:
        "keep exactly one application CLI entry point in the repository, then run bun src/cli-inventory/cli-inventory.ts <repository root> again.",
    });
  },
  processWatchdog(1),
);

test(
  "scripts/template-upgrade-gate.ts prints its cause and a Repair when its target is older than its bases",
  async () => {
    const ran = await spawnBounded(
      [
        process.execPath,
        join(root, "scripts/template-upgrade-gate.ts"),
        "--to",
        `${TEMPLATE_UPGRADE_FLOOR}~1`,
      ],
      { cwd: root },
    );
    expect(ran.exit, ran.stderr).toBe(1);
    expect(ran.stderr).toMatch(refusalLine("upgrade-gate"));
  },
  processWatchdog(1),
);

test.each([
  [
    "src/bootstrap/bootstrap.ts",
    [
      "--destination",
      "Not-A-Name",
      "--source-packet",
      "https://example.test/spec",
    ],
  ],
  ["src/template-upgrade/template-upgrade.ts", ["plan"]],
] as const)(
  "%s prints its cause and a Repair line through writeCliError when it refuses",
  async (entry, args) => {
    const folder = testFolder("refusal-entry-cli-error-");
    folders.push(folder);
    const ran = await spawnBounded(
      [process.execPath, join(root, entry), ...args],
      { cwd: folder, env: { ...process.env, GIT_CEILING_DIRECTORIES: folder } },
    );
    expect(ran.exit, ran.stderr).toBe(2);
    expect(ran.stderr).toMatch(/^Repair: \S/m);
  },
  processWatchdog(1),
);

test(
  "the shipped check-standards-block prints its cause and a Repair when the repository files it reads are missing",
  async () => {
    const folder = shippedScriptsCopy("refusal-entry-standards-");
    const ran = await spawnBounded(
      [process.execPath, join(folder, "scripts/check-standards-block.ts")],
      { cwd: folder },
    );
    expect(ran.exit, ran.stderr).toBe(2);
    expect(ran.stderr).toMatch(refusalLine("check:standards-block"));
    expect(ran.stderr).toContain("ENOENT");
  },
  processWatchdog(1),
);

test(
  "the shipped check-file-size prints its cause and a Repair when git cannot list the repository's files",
  async () => {
    const folder = shippedScriptsCopy("refusal-entry-file-size-");
    writeFileSync(join(folder, "README.md"), "# Not a repository\n");
    const ran = await spawnBounded(
      [process.execPath, join(folder, "scripts/check-file-size.ts")],
      { cwd: folder, env: { ...process.env, GIT_CEILING_DIRECTORIES: folder } },
    );
    expect(ran.exit, ran.stderr).toBe(2);
    expect(ran.stderr).toMatch(refusalLine("check:file-size"));
  },
  processWatchdog(1),
);
