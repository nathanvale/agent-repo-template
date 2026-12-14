import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ONE_PACKAGE_LAYOUT } from "../../../src/shared/layout.ts";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade/template-upgrade.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

const folder = ownedFolders();

const baseBunfig = `# keep this comment
[install]
auto = "disable"
linker = "isolated"
minimumReleaseAge = "3d"

[test]
preload = ["./tests/support/test-run-folder.ts"]
onlyFailures = true
`;

const targetBunfig = `env = false

# keep this comment
[install]
auto = "disable"
linker = "isolated"
minimumReleaseAge = "3d"

[test]
preload = ["./tests/support/test-run-folder.ts", "./tests/support/quiet-test-output.ts"]
onlyFailures = true
`;

async function runBunfigMerge(options: {
  readonly oursText: string;
  readonly oldText: string;
  readonly newText: string;
}) {
  const oldFolder = folder("bunfig-old-");
  const newFolder = folder("bunfig-new-");
  const targetFolder = folder("bunfig-target-");
  writeFileSync(join(oldFolder, "bunfig.toml"), options.oldText);
  writeFileSync(join(newFolder, "bunfig.toml"), options.newText);
  writeFileSync(join(targetFolder, "bunfig.toml"), options.oursText);
  const rows = await mergeTemplateUpgradeTrees(
    { oldFolder, newFolder, targetFolder },
    ONE_PACKAGE_LAYOUT,
  );
  return {
    row: rows.find((entry) => entry.path === "bunfig.toml"),
    written: readFileSync(join(targetFolder, "bunfig.toml"), "utf8"),
  };
}

describe("bunfig.toml [test] preload merge", () => {
  test("merges starter-kit preloads first and consumer preloads second while preserving env = false, comments and other keys", async () => {
    const oursText = baseBunfig.replace(
      'preload = ["./tests/support/test-run-folder.ts"]',
      'preload = ["./tests/support/test-run-folder.ts", "./tests/support/wiki-preload.ts"]',
    );
    const { row, written } = await runBunfigMerge({
      oursText,
      oldText: baseBunfig,
      newText: targetBunfig,
    });
    expect(row?.outcome).toBe("merge");
    expect(written).not.toContain("<<<<<<<");
    expect(written).toContain("# keep this comment");
    const parsed: unknown = Bun.TOML.parse(written);
    expect(parsed).toMatchObject({
      env: false,
      install: {
        auto: "disable",
        linker: "isolated",
        minimumReleaseAge: "3d",
      },
      test: {
        preload: [
          "./tests/support/test-run-folder.ts",
          "./tests/support/quiet-test-output.ts",
          "./tests/support/wiki-preload.ts",
        ],
        onlyFailures: true,
      },
    });
  });

  test("deduplicates entries in template order and restores a starter-kit preload the repository removed", async () => {
    const oursText = baseBunfig.replace(
      'preload = ["./tests/support/test-run-folder.ts"]',
      'preload = ["./tests/support/wiki-preload.ts", "./tests/support/quiet-test-output.ts", "./tests/support/wiki-preload.ts"]',
    );
    const { row, written } = await runBunfigMerge({
      oursText,
      oldText: baseBunfig,
      newText: targetBunfig,
    });
    expect(row?.outcome).toBe("merge");
    expect(Bun.TOML.parse(written)).toMatchObject({
      test: {
        preload: [
          "./tests/support/test-run-folder.ts",
          "./tests/support/quiet-test-output.ts",
          "./tests/support/wiki-preload.ts",
        ],
      },
    });
  });

  test("refuses malformed TOML and non-string preload entries fail-closed with a Repair", async () => {
    const malformed = await runBunfigMerge({
      oursText: "[test\npreload = [",
      oldText: baseBunfig,
      newText: targetBunfig,
    });
    expect(malformed.row?.outcome).toBe("conflict");
    expect(malformed.row?.reason).toContain("not valid TOML");
    expect(malformed.row?.reason).toContain("Repair:");

    const nonString = await runBunfigMerge({
      oursText: baseBunfig.replace(
        'preload = ["./tests/support/test-run-folder.ts"]',
        "preload = [42]",
      ),
      oldText: baseBunfig,
      newText: targetBunfig,
    });
    expect(nonString.row?.outcome).toBe("conflict");
    expect(nonString.row?.reason).toContain("non-string or empty entry");
    expect(nonString.row?.reason).toContain("Repair:");
  });

  test("preserves CRLF line endings and trailing inline comment on the preload line", async () => {
    const crlfBase = baseBunfig.replaceAll("\n", "\r\n");
    const crlfTarget = targetBunfig.replaceAll("\n", "\r\n");
    const crlfOurs = crlfBase.replace(
      'preload = ["./tests/support/test-run-folder.ts"]',
      'preload = ["./tests/support/test-run-folder.ts", "./tests/support/wiki-preload.ts"] # keep preload note',
    );
    const { row, written } = await runBunfigMerge({
      oursText: crlfOurs,
      oldText: crlfBase,
      newText: crlfTarget,
    });
    expect(row?.outcome).toBe("merge");
    expect(written).toContain("\r\n");
    expect(written.replaceAll("\r\n", "")).not.toContain("\n");
    expect(written).toContain("# keep preload note");
    expect(Bun.TOML.parse(written)).toMatchObject({
      test: {
        preload: [
          "./tests/support/test-run-folder.ts",
          "./tests/support/quiet-test-output.ts",
          "./tests/support/wiki-preload.ts",
        ],
      },
    });
  });
});
