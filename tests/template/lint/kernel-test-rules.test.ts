import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import {
  loadBiomeGroups,
  loadFallowTargets,
} from "../../../config/comment-markers.mjs";
import kernelTestRules from "../../../config/kernel-test-rules.mjs";
import { ownedFolders } from "../../support/fixture-files.ts";
import { hits, templateSourceFile } from "../../support/template-lint.ts";

const folder = ownedFolders();
const testFile = "tests/template/doctor/doctor.test.ts";

test("tests-stub-tools traces .join() targets and import x = require(...) does not crash shared rules", async () => {
  const joinedStub = await hits(
    "tests-stub-tools",
    testFile,
    [
      'import { symlinkSync } from "node:fs";',
      'symlinkSync(["/usr", "bin", "env"].join("/"), "fake-git");',
    ].join("\n"),
  );
  expect(joinedStub.map((hit) => hit.line)).toEqual([2]);

  const tsRequire = await hits(
    "tests-no-sleep",
    testFile,
    ['import timers = require("node:timers/promises");', "void timers;"].join(
      "\n",
    ),
  );
  expect(tsRequire).toEqual([]);

  const folderViaJoin = await hits(
    "tests-use-test-folder",
    testFile,
    [
      'const fsMod = require(["node", "fs"].join(":"));',
      'fsMod.mkdtempSync("prefix-");',
    ].join("\n"),
  );
  expect(folderViaJoin.map((hit) => hit.line)).toEqual([2]);
});

test("tests-use-bounded-runner enforces configured owners in kernel-test-rules", () => {
  const linter = new Linter({ configType: "flat" });
  const config: Linter.Config[] = [
    {
      files: ["**/*.ts"],
      languageOptions: { parser: tseslint.parser },
      plugins: { repository: kernelTestRules },
      rules: {
        "repository/tests-use-bounded-runner": [
          "error",
          { owners: ["tests/support/process.ts"] },
        ],
      },
    },
  ];
  const refused = linter.verify('Bun.spawn(["git", "status"]);\n', config, {
    filename: "tests/example.test.ts",
  });
  expect(refused.map((hit) => hit.ruleId)).toEqual([
    "repository/tests-use-bounded-runner",
  ]);
  const admitted = linter.verify('Bun.spawn(["git", "status"]);\n', config, {
    filename: "tests/support/process.ts",
  });
  expect(admitted).toEqual([]);
});

test("comment-markers loaders load valid schemas and fail closed on corrupt files", () => {
  expect(loadBiomeGroups().has("format")).toBe(true);
  expect(loadFallowTargets().has("unused-export")).toBe(true);

  const dir = folder("comment-markers-");
  const badJson = join(dir, "bad.json");
  writeFileSync(badJson, "{ broken\n");
  expect(() => loadBiomeGroups(badJson)).toThrow("malformed JSON");
  expect(() => loadFallowTargets(badJson)).toThrow("malformed JSON");
});

test("tests-stub-tools refuses fs.cp and fs.cpSync on system binaries", async () => {
  for (const code of [
    'import { cpSync } from "node:fs";\ncpSync("/bin/sh", dest);',
    'import { cp } from "node:fs";\ncp("/usr/bin/env", dest, () => {});',
    'import { cp } from "node:fs/promises";\nawait cp("/usr/local/bin/tool", dest);',
  ]) {
    const found = await hits("tests-stub-tools", testFile, code);
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("Repair:");
  }
});

test("no-locale-compare resolves knownString chains deeper than 8 levels", async () => {
  const deepConcat =
    'export const key = "l"+"o"+"c"+"a"+"l"+"e"+"C"+"o"+"m"+"p"+"a"+"r"+"e";';
  const found = await hits("no-locale-compare", templateSourceFile, deepConcat);
  expect(found).toHaveLength(1);
});
