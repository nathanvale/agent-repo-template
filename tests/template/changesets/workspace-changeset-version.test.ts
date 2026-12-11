import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  cpSync,
  existsSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import {
  invoke,
  requireSuccess,
  runIn,
  stageGeneratedRepository,
} from "../../support/bootstrap-cli-fixture.ts";
import { commitIn, gitEnv, inherited } from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import { testFolder } from "../../support/test-folder.ts";

const ROOT_PACKAGE = "workspace-app";
const WORKSPACE_PACKAGES: ReadonlyMap<string, string> = new Map([
  ["@repo/demo", "packages/demo"],
  ["@repo/repository-checks", "packages/repository-checks"],
  ["@repo/test-support", "packages/test-support"],
]);

const folders: string[] = [];
let installed = "";

beforeAll(async () => {
  const parent = testFolder("workspace-changeset-version-");
  folders.push(parent);
  installed = join(parent, ROOT_PACKAGE);
  requireSuccess(
    await invoke(
      "--destination",
      installed,
      "--source-packet",
      "https://example.test/spec",
      "--front-door-package",
      "packages/demo",
      "--json",
    ),
    "bootstrap",
  );
  requireSuccess(
    await runIn(installed, ["install"], {}),
    "bun install writes the bun.lock and node_modules changeset version reads",
  );
}, processWatchdog(6));

afterAll(() => {
  for (const folder of folders)
    rmSync(folder, { force: true, recursive: true });
});

function copyOfInstalled(configChange?: (config: unknown) => unknown): string {
  const parent = testFolder("workspace-changeset-version-");
  folders.push(parent);
  const copy = join(parent, ROOT_PACKAGE);
  cpSync(installed, copy, {
    recursive: true,
    filter: (path) => !path.split(sep).includes("node_modules"),
  });
  if (configChange !== undefined) {
    const configPath = join(copy, ".changeset/config.json");
    writeFileSync(
      configPath,
      `${JSON.stringify(configChange(JSON.parse(readFileSync(configPath, "utf8"))))}\n`,
    );
  }
  stageGeneratedRepository(copy);
  commitIn(copy, "baseline", {});
  symlinkSync(join(installed, "node_modules"), join(copy, "node_modules"));
  return copy;
}

function versionOf(repository: string, folder: string): unknown {
  return Reflect.get(
    Object(
      JSON.parse(
        readFileSync(join(repository, folder, "package.json"), "utf8"),
      ),
    ),
    "version",
  );
}

async function changesetVersion(
  repository: string,
  releases: string,
  summary: string,
) {
  commitIn(repository, "changeset", {
    ".changeset/workspace-change.md": `---\n${releases}\n---\n\n${summary}\n`,
  });
  const run = await spawnBounded(
    [
      process.execPath,
      join(repository, "node_modules/.bin/changeset"),
      "version",
    ],
    {
      cwd: repository,
      env: { ...inherited(), ...gitEnv, NO_COLOR: "1", FORCE_COLOR: "0" },
      processGroup: true,
    },
  );
  return {
    exit: run.exit,
    output: run.exit === 0 ? "" : `${run.stdout}${run.stderr}`,
    root: versionOf(repository, "."),
    packages: Object.fromEntries(
      [...WORKSPACE_PACKAGES].map(([name, folder]) => [
        name,
        versionOf(repository, folder),
      ]),
    ),
    packageChangelogs: [...WORKSPACE_PACKAGES]
      .filter(([, folder]) =>
        existsSync(join(repository, folder, "CHANGELOG.md")),
      )
      .map(([name]) => name),
    rootChangelogEntry:
      existsSync(join(repository, "CHANGELOG.md")) &&
      readFileSync(join(repository, "CHANGELOG.md"), "utf8").includes(summary),
    pendingChangeset: existsSync(
      join(repository, ".changeset/workspace-change.md"),
    ),
  };
}

const unchangedPackages = {
  "@repo/demo": "0.0.0",
  "@repo/repository-checks": "0.0.0",
  "@repo/test-support": "0.0.0",
};

test(
  "in a Bootstrapped Workspace repository, changeset version with a changeset naming the root bumps only the root",
  async () => {
    expect(
      await changesetVersion(
        copyOfInstalled(),
        `"${ROOT_PACKAGE}": minor`,
        "A root change.",
      ),
    ).toEqual({
      exit: 0,
      output: "",
      root: "0.1.0",
      packages: unchangedPackages,
      packageChangelogs: [],
      rootChangelogEntry: true,
      pendingChangeset: false,
    });
  },
  processWatchdog(2),
);

test(
  "in a Bootstrapped Workspace repository, changeset version with a changeset naming @repo/demo gives that package no version",
  async () => {
    expect(
      await changesetVersion(
        copyOfInstalled(),
        '"@repo/demo": minor',
        "A Front door package change.",
      ),
    ).toEqual({
      exit: 0,
      output: "",
      root: "0.0.0",
      packages: unchangedPackages,
      packageChangelogs: [],
      rootChangelogEntry: false,
      pendingChangeset: true,
    });
  },
  processWatchdog(2),
);

test(
  "positive control: without the ignore setting, the same @repo/demo changeset versions that package",
  async () => {
    const result = await changesetVersion(
      copyOfInstalled((config) => ({ ...Object(config), ignore: [] })),
      '"@repo/demo": minor',
      "A Front door package change.",
    );
    expect({
      exit: result.exit,
      demo: result.packages["@repo/demo"],
      packageChangelogs: result.packageChangelogs,
    }).toEqual({
      exit: 0,
      demo: "0.1.0",
      packageChangelogs: ["@repo/demo"],
    });
  },
  processWatchdog(2),
);
