import { afterAll, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { runNamesCheck } from "../../../scripts/check-names.ts";
import {
  publicSurfaceFile,
  repositoryWorkspacePackages,
} from "../../../scripts/public-surface.ts";
import { write } from "../../support/fixture-files.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  checkNames,
  fileSizeRecordedHitsPath,
  fixtureRepository,
  removeFixtureTrees,
  repository,
  runFixtureGit,
  runInFixture,
} from "./fixture-tree.ts";

afterAll(removeFixtureTrees);

async function workspaceFixture(
  surfaceExports: readonly string[] = [],
  workspaces: unknown = ["packages/*", "tools/*"],
): Promise<string> {
  const root = await fixtureRepository();
  symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  const rootPackage = JSON.parse(
    await Bun.file(`${root}/package.json`).text(),
  ) as Record<string, unknown>;
  write(
    root,
    "package.json",
    JSON.stringify({
      ...rootPackage,
      workspaces,
    }),
  );
  write(root, "packages/demo/package.json", '{"name":"@fixture/demo"}\n');
  write(root, "packages/demo/src/index.ts", "export const demo = 1;\n");
  write(root, "tools/helper/package.json", '{"name":"@fixture/helper"}\n');
  write(root, "tools/helper/src/index.ts", "export const helper = 1;\n");
  write(
    root,
    publicSurfaceFile,
    JSON.stringify({
      exports: surfaceExports,
      consumedExports: [],
      importers: [],
    }),
  );
  await runFixtureGit(
    root,
    "add",
    "--",
    "package.json",
    "packages/demo/package.json",
    "packages/demo/src/index.ts",
    "tools/helper/package.json",
    "tools/helper/src/index.ts",
    publicSurfaceFile,
  );
  await runFixtureGit(root, "commit", "--quiet", "-m", "workspace");
  return root;
}

test(
  "WP.a check:names on a workspace fixture with no repository.json refuses tests in packages/demo/src/ and root tests/, and judges tools/*",
  async () => {
    const uncovered = await workspaceFixture(["packages/*/src/**/*.ts"]);
    const toolUncovered = await checkNames(uncovered, [
      "tools/helper/tests/helper.test.ts",
    ]);
    expect(toolUncovered.exit).toBe(1);
    expect(toolUncovered.stderr).toContain(
      `tools/helper/src is a Workspace package's source that the public surface does not cover`,
    );

    const covered = await workspaceFixture([
      "packages/*/src/**/*.ts",
      "tools/*/src/**/*.ts",
    ]);
    const inPackageSrc = await checkNames(covered, [
      "packages/demo/src/demo.test.ts",
    ]);
    expect(inPackageSrc.exit).toBe(1);
    expect(inPackageSrc.stderr).toContain("packages/demo/src/demo.test.ts");
    expect(inPackageSrc.stderr).toContain("packages/demo/tests/");

    const inRootTests = await checkNames(covered, ["tests/loose.test.ts"]);
    expect(inRootTests.exit).toBe(1);
    expect(inRootTests.stderr).toContain("tests/loose.test.ts");
    expect(inRootTests.stderr).toContain("root tests/ folder");

    const inRootSrc = await checkNames(covered, ["src/index.ts"]);
    expect(inRootSrc.exit).toBe(1);
    expect(inRootSrc.stderr).toContain("root src/ folder");

    mkdirSync(join(covered, "src"), { recursive: true });
    const toolCallInExistingRootSrc = await runNamesCheck(["--tool-call"], {
      root: covered,
      cwd: covered,
      stdin: () =>
        Promise.resolve(
          JSON.stringify({
            tool_name: "Write",
            tool_input: { file_path: join(covered, "src/extra.ts") },
          }),
        ),
    });
    expect(
      toolCallInExistingRootSrc.code,
      toolCallInExistingRootSrc.stderr,
    ).toBe(1);
    expect(toolCallInExistingRootSrc.stderr).toContain("src/extra.ts");

    const inPackageTests = await checkNames(covered, [
      "packages/demo/tests/demo.test.ts",
      "tools/helper/tests/helper.test.ts",
    ]);
    expect(inPackageTests).toEqual({ stdout: "", stderr: "", exit: 0 });
  },
  processWatchdog(2),
);

test(
  "WP.b working tree and --staged read package.json and tracked paths independently, honoring ! exclusions and ignoring untracked package.json",
  async () => {
    const root = await workspaceFixture([
      "packages/*/src/**/*.ts",
      "tools/*/src/**/*.ts",
    ]);
    write(
      root,
      "packages/excluded/package.json",
      '{"name":"@fixture/excluded"}\n',
    );
    write(
      root,
      "packages/untracked/package.json",
      '{"name":"@fixture/untracked"}\n',
    );
    await runFixtureGit(root, "add", "--", "packages/excluded/package.json");

    const rootPackage = JSON.parse(
      await Bun.file(`${root}/package.json`).text(),
    ) as Record<string, unknown>;
    write(
      root,
      "package.json",
      JSON.stringify({
        ...rootPackage,
        workspaces: {
          packages: ["packages/*", "!packages/excluded", "tools/*"],
        },
      }),
    );
    await runFixtureGit(root, "add", "--", "package.json");
    write(
      root,
      "package.json",
      JSON.stringify({ scripts: rootPackage.scripts }),
    );

    expect(repositoryWorkspacePackages(root, true)).toEqual([
      "packages/demo",
      "tools/helper",
    ]);
    expect(repositoryWorkspacePackages(root, false)).toEqual(["."]);

    write(root, "packages/demo/src/bad.test.ts", "export {};\n");
    await runFixtureGit(root, "add", "--", "packages/demo/src/bad.test.ts");
    const refused = await checkNames(root, ["--staged"]);
    expect(refused.exit).toBe(1);
    expect(refused.stderr).toContain("packages/demo/src/bad.test.ts");
    expect(refused.stderr).toContain("packages/demo/tests/");

    await runFixtureGit(
      root,
      "reset",
      "HEAD",
      "--",
      "packages/demo/src/bad.test.ts",
    );
    write(root, "tools/helper/tests/good.test.ts", "export {};\n");
    await runFixtureGit(root, "add", "--", "tools/helper/tests/good.test.ts");
    expect(await checkNames(root, ["--staged"])).toEqual({
      stdout: "",
      stderr: "",
      exit: 0,
    });
  },
  processWatchdog(2),
);

test(
  "WP.c a one-package fixture keeps today's test placement behavior with and without repository.json",
  async () => {
    const root = await fixtureRepository();
    expect(await checkNames(root, ["tests/loose.test.ts"])).toEqual({
      stdout: "",
      stderr: "",
      exit: 0,
    });

    write(
      root,
      "repository.json",
      JSON.stringify({
        web: "https://github.com/nathanvale/bun-typescript-template",
        checkCommitsSince: "0".repeat(40),
        testAreas: [
          {
            name: "template",
            folder: "tests/template",
            holds: "folder",
            subfolders: true,
          },
        ],
      }),
    );
    const refused = await checkNames(root, ["tests/loose.test.ts"]);
    expect(refused.exit).toBe(1);
    expect(refused.stderr).toContain(
      "outside the folders repository.json gives test files",
    );
  },
  processWatchdog(2),
);

test(
  "WP.d check:file-size on a workspace fixture passes within the limit and fails on an oversized package file",
  async () => {
    const root = await workspaceFixture([
      "packages/*/src/**/*.ts",
      "tools/*/src/**/*.ts",
    ]);
    write(root, fileSizeRecordedHitsPath, "{}\n");
    await runFixtureGit(root, "add", "--", fileSizeRecordedHitsPath);
    const clean = await runInFixture(
      [process.execPath, "run", "--silent", "check:file-size"],
      root,
    );
    expect(clean.exit).toBe(0);
    expect(clean.stderr).toBe("");

    write(
      root,
      "tools/helper/src/oversized.ts",
      `export const text = "${"word ".repeat(5_001)}";\n`,
    );
    await runFixtureGit(root, "add", "--", "tools/helper/src/oversized.ts");
    const oversized = await runInFixture(
      [process.execPath, "run", "--silent", "check:file-size"],
      root,
    );
    expect(oversized.exit).toBe(1);
    expect(oversized.stderr).toContain("tools/helper/src/oversized.ts");
    expect(oversized.stderr).toContain("5000-token limit");
  },
  processWatchdog(2),
);

test(
  "WP.e repositoryWorkspacePackages omits a workspace folder whose package.json has no string name in working tree and --staged",
  async () => {
    const root = await workspaceFixture([
      "packages/*/src/**/*.ts",
      "tools/*/src/**/*.ts",
    ]);
    write(root, "packages/unnamed/package.json", "{}\n");
    await runFixtureGit(root, "add", "--", "packages/unnamed/package.json");
    expect(repositoryWorkspacePackages(root, false)).toEqual([
      "packages/demo",
      "tools/helper",
    ]);
    expect(repositoryWorkspacePackages(root, true)).toEqual([
      "packages/demo",
      "tools/helper",
    ]);
  },
  processWatchdog(2),
);

test(
  "WP.f a Workspace package whose root index.ts sits outside the public surface fails coverage and passes once covered",
  async () => {
    const root = await workspaceFixture([
      "packages/*/src/**/*.ts",
      "tools/*/src/**/*.ts",
    ]);
    for (const entryName of ["index.ts", "cli.ts", "main.mts"]) {
      const pkg = `packages/root-${entryName.split(".")[0]}`;
      write(root, `${pkg}/package.json`, `{"name":"@fixture/${pkg}"}\n`);
      write(root, `${pkg}/${entryName}`, "export const entry = 1;\n");
      await runFixtureGit(
        root,
        "add",
        "--",
        `${pkg}/package.json`,
        `${pkg}/${entryName}`,
      );
      const uncovered = await checkNames(root, ["--staged"]);
      expect(uncovered.exit).toBe(1);
      expect(uncovered.stderr).toContain(
        `${pkg} is a Workspace package's source that the public surface does not cover`,
      );
      expect(uncovered.stderr).toContain("Repair:");

      const surface = JSON.parse(
        await Bun.file(`${root}/${publicSurfaceFile}`).text(),
      ) as {
        exports: string[];
        consumedExports: string[];
        importers: string[];
      };
      write(
        root,
        publicSurfaceFile,
        JSON.stringify({
          ...surface,
          exports: [...surface.exports, `${pkg}/${entryName}`],
        }),
      );
      await runFixtureGit(root, "add", "--", publicSurfaceFile);
      expect(await checkNames(root, ["--staged"])).toEqual({
        stdout: "",
        stderr: "",
        exit: 0,
      });
    }
  },
  processWatchdog(2),
);

test(
  "WP.g a Workspace package with covered src/ still fails when a root source file sits outside the public surface, and vice versa",
  async () => {
    const root = await workspaceFixture([
      "packages/*/src/**/*.ts",
      "tools/*/src/**/*.ts",
    ]);
    for (const [pkg, entryName] of [
      ["packages/demo", "index.ts"],
      ["tools/helper", "cli.mts"],
    ] as const) {
      const rootFile = `${pkg}/${entryName}`;
      write(root, rootFile, "export const entry = 1;\n");
      await runFixtureGit(root, "add", "--", rootFile);
      const uncovered = await checkNames(root, ["--staged"]);
      expect(uncovered.exit).toBe(1);
      expect(uncovered.stderr).toContain(rootFile);
      expect(uncovered.stderr).toContain(
        `${pkg} is a Workspace package's source that the public surface does not cover`,
      );
      expect(uncovered.stderr).toContain("Repair:");

      const surface = JSON.parse(
        await Bun.file(`${root}/${publicSurfaceFile}`).text(),
      ) as {
        exports: string[];
        consumedExports: string[];
        importers: string[];
      };
      write(
        root,
        publicSurfaceFile,
        JSON.stringify({
          ...surface,
          exports: [...surface.exports, rootFile],
        }),
      );
      await runFixtureGit(root, "add", "--", publicSurfaceFile);
      expect(await checkNames(root, ["--staged"])).toEqual({
        stdout: "",
        stderr: "",
        exit: 0,
      });
    }

    write(
      root,
      publicSurfaceFile,
      JSON.stringify({
        exports: [
          "packages/demo/index.ts",
          "tools/*/src/**/*.ts",
          "tools/helper/cli.mts",
        ],
        consumedExports: [],
        importers: [],
      }),
    );
    await runFixtureGit(root, "add", "--", publicSurfaceFile);
    const uncoveredSrc = await checkNames(root, ["--staged"]);
    expect(uncoveredSrc.exit).toBe(1);
    expect(uncoveredSrc.stderr).toContain(
      "packages/demo/src is a Workspace package's source that the public surface does not cover",
    );
    expect(uncoveredSrc.stderr).toContain("Repair:");
  },
  processWatchdog(2),
);

test(
  "WP.h a covered Workspace package root source file does not mask uncovered root source files in the same package",
  async () => {
    const root = await workspaceFixture([
      "packages/*/src/**/*.ts",
      "tools/*/src/**/*.ts",
      "packages/demo/cli.ts",
    ]);
    write(root, "packages/demo/cli.ts", "export const cli = 1;\n");
    write(root, "packages/demo/index.ts", "export const index = 1;\n");
    write(root, "packages/demo/extra.mts", "export const extra = 1;\n");
    await runFixtureGit(
      root,
      "add",
      "--",
      "packages/demo/cli.ts",
      "packages/demo/index.ts",
      "packages/demo/extra.mts",
    );

    const uncovered = await checkNames(root, ["--staged"]);
    expect(uncovered.exit).toBe(1);
    expect(uncovered.stderr).toContain("packages/demo/index.ts");
    expect(uncovered.stderr).toContain("packages/demo/extra.mts");
    expect(uncovered.stderr).not.toContain("packages/demo/cli.ts");
    expect(uncovered.stderr).toContain(
      "packages/demo is a Workspace package's source that the public surface does not cover",
    );
    expect(uncovered.stderr).toContain("Repair:");

    write(
      root,
      publicSurfaceFile,
      JSON.stringify({
        exports: [
          "packages/*/src/**/*.ts",
          "tools/*/src/**/*.ts",
          "packages/demo/*.ts",
          "packages/demo/extra.mts",
        ],
        consumedExports: [],
        importers: [],
      }),
    );
    await runFixtureGit(root, "add", "--", publicSurfaceFile);
    expect(await checkNames(root, ["--staged"])).toEqual({
      stdout: "",
      stderr: "",
      exit: 0,
    });
  },
  processWatchdog(2),
);
