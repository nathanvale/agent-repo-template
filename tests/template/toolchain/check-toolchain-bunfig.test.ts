import { afterAll, describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  checkToolchain,
  TOOLCHAIN_DIAGNOSTICS,
} from "../../../scripts/check-toolchain.ts";
import {
  checkBunfigFiles,
  loadBunfigFiles,
} from "../../../scripts/toolchain-workflows.ts";
import {
  fakeMiseAdapter,
  loadMiseContractRecording,
  miseVersionLiteral,
  readRealMiseLock,
  readRealMiseToml,
  writeFixtureFiles,
} from "../../support/mise-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const repository = join(import.meta.dir, "../../..");
const repair = `Repair: ${TOOLCHAIN_DIAGNOSTICS.D26.repair}`;
const folders: string[] = [];

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { recursive: true, force: true });
});

function refusal(file: string, cause: string): string {
  return `D26: ${file} ${cause} ${repair}`;
}

describe("check:toolchain on a bunfig.toml's env setting", () => {
  test.each<[string, string, string[]]>([
    [
      "env = false above [test]",
      "env = false\n\n[test]\ncoverage = true\n",
      [],
    ],
    ["env = false alone", "env = false\n", []],
    [
      "no env key",
      "[test]\ncoverage = true\n",
      [refusal("bunfig.toml", "does not set top-level env = false.")],
    ],
    [
      "env = true",
      "env = true\n",
      [refusal("bunfig.toml", "does not set top-level env = false.")],
    ],
    [
      'env = "false" (a string)',
      'env = "false"\n',
      [refusal("bunfig.toml", "does not set top-level env = false.")],
    ],
    [
      "env = false inside [test]",
      "[test]\nenv = false\n",
      [refusal("bunfig.toml", "does not set top-level env = false.")],
    ],
    [
      "TOML that does not parse",
      "[test\n",
      [
        refusal(
          "bunfig.toml",
          "is not valid TOML, so Bun may read an env file.",
        ),
      ],
    ],
  ])("%s", (_name, content, details) => {
    expect(
      checkBunfigFiles([{ file: "bunfig.toml", content }]).map(
        (finding) => finding.detail,
      ),
    ).toEqual(details);
  });

  test("names each refused file, root and package alike, as a FAIL", () => {
    const findings = checkBunfigFiles([
      { file: "bunfig.toml", content: "env = false\n" },
      { file: "packages/cli/bunfig.toml", content: "[test]\n" },
    ]);
    expect(findings).toEqual([
      {
        id: "D26",
        severity: "FAIL",
        check: "bunfig",
        detail: refusal(
          "packages/cli/bunfig.toml",
          "does not set top-level env = false.",
        ),
      },
    ]);
  });

  test("checkToolchain refuses a package bunfig.toml without env = false in a repository whose mise files pass", async () => {
    const root = testFolder("check-toolchain-bunfig-");
    folders.push(root);
    writeFixtureFiles(root, {
      "mise.toml": readRealMiseToml(),
      "mise.lock": readRealMiseLock(),
      "bunfig.toml": "env = false\n",
      "packages/cli/bunfig.toml": "[test]\ncoverage = true\n",
    });
    const findings = await checkToolchain({
      root,
      includeWorkflows: false,
      includeSupportFloor: false,
      mise: fakeMiseAdapter({
        version: { kind: "ok", version: miseVersionLiteral("2026.12.4") },
        checkLock: {
          kind: "ok",
          entries: loadMiseContractRecording().locks.good,
        },
      }),
    });
    expect(findings.map((finding) => finding.detail)).toEqual([
      refusal(
        "packages/cli/bunfig.toml",
        "does not set top-level env = false.",
      ),
    ]);
  });

  test("checkToolchain on a root folder that does not exist reports only the missing mise.toml and judges no bunfig.toml", async () => {
    const root = join(testFolder("check-toolchain-bunfig-"), "missing");
    folders.push(dirname(root));
    expect(await loadBunfigFiles(root)).toEqual([]);
    const findings = await checkToolchain({
      root,
      includeWorkflows: false,
      includeVersionDrift: false,
    });
    expect(findings.map((finding) => finding.detail)).toEqual([
      `D21: mise.toml is missing. Repair: ${TOOLCHAIN_DIAGNOSTICS.D21.repair}`,
    ]);
  });

  test("every bunfig.toml the template ships or a generated repository gets sets top-level env = false", async () => {
    const files = await loadBunfigFiles(repository);
    expect(files.map((file) => file.file)).toEqual([
      "bunfig.toml",
      "generated-repository/overlay/bunfig.toml",
      "generated-repository/overlay/packages/front-door-package/bunfig.toml",
      "generated-repository/overlay/packages/repository-checks/bunfig.toml",
      "generated-repository/settings/bunfig.toml",
    ]);
    expect(checkBunfigFiles(files)).toEqual([]);
  });
});
