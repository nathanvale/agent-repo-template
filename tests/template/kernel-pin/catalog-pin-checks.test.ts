import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readPackageKernelPin } from "../../../scripts/template-upgrade-gate-git.ts";
import {
  bundleEntry,
  bundleOutput,
  bundleRepository,
  pinnedCommit,
  runScript,
} from "../../support/bundles-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import {
  bootstrapRow,
  kernelRowFixture,
} from "../../support/recipe-fixture.ts";

const folder = ownedFolders();
const KERNEL = "agent-cli-kernel";
const kernelSpec = `github:nathanvale/${KERNEL}#${pinnedCommit}`;
const mainSpec = `github:nathanvale/${KERNEL}#main`;

type Catalogs = Readonly<Record<string, unknown>>;

function catalogManifest(
  catalogs: Catalogs,
  specifier = "catalog:",
): Record<string, unknown> {
  return {
    name: "catalog-fixture",
    workspaces: { packages: [], ...catalogs },
    dependencies: { [KERNEL]: specifier },
  };
}

describe("the upgrade gate reads the kernel Pin through the catalog", () => {
  test("reads the commit from catalog:, catalog:default and a catalogs.default entry, and from a direct Pin as on main", () => {
    const manifests: readonly Record<string, unknown>[] = [
      catalogManifest({ catalog: { [KERNEL]: kernelSpec } }),
      catalogManifest({ catalog: { [KERNEL]: kernelSpec } }, "catalog:default"),
      catalogManifest({ catalogs: { default: { [KERNEL]: kernelSpec } } }),
      catalogManifest(
        { catalogs: { kernel: { [KERNEL]: kernelSpec } } },
        "catalog:kernel",
      ),
      { name: "direct", dependencies: { [KERNEL]: kernelSpec } },
    ];
    expect(
      manifests.map((manifest) =>
        readPackageKernelPin(JSON.stringify(manifest)),
      ),
    ).toEqual(manifests.map(() => pinnedCommit));
  });

  test("refuses a non-commit entry, a missing entry and a duplicated entry, naming the catalog entry", () => {
    const cases: readonly [Record<string, unknown>, string][] = [
      [
        catalogManifest({ catalog: { [KERNEL]: mainSpec } }),
        `package.json workspaces.catalog["${KERNEL}"] ("${mainSpec}") is not pinned to a full 40-character commit. Repair: pin "${KERNEL}" to a full 40-character commit (#<40-hex>) in workspaces.catalog of package.json.`,
      ],
      [
        catalogManifest({ catalog: {} }),
        `package.json workspaces.catalog["${KERNEL}"] is missing. Repair: add "${KERNEL}" pinned to a full 40-character commit (#<40-hex>) in workspaces.catalog of package.json.`,
      ],
      [
        catalogManifest({
          catalog: { [KERNEL]: kernelSpec },
          catalogs: { default: { [KERNEL]: kernelSpec } },
        }),
        `package.json lists "${KERNEL}" in both workspaces.catalog and workspaces.catalogs.default, which Bun refuses. Repair: keep "${KERNEL}" in only one of workspaces.catalog and workspaces.catalogs.default of package.json, pinned to a full 40-character commit (#<40-hex>).`,
      ],
    ];
    for (const [manifest, message] of cases)
      expect(() => readPackageKernelPin(JSON.stringify(manifest))).toThrow(
        message,
      );
  });

  test("refuses a package.json that is an array or null, naming the repair", () => {
    for (const text of ["[]", "null"])
      expect(() => readPackageKernelPin(text)).toThrow(
        "package.json is not a JSON object. Repair: restore package.json to a JSON object with the kernel Pin, then run the upgrade gate again.",
      );
  });

  test("refuses a direct Pin that is missing or names no full commit, as on main", () => {
    const cases: readonly [Record<string, unknown>, string][] = [
      [
        { name: "direct" },
        `package.json has no dependencies.${KERNEL} Pin. Repair: add "${KERNEL}" pinned to a full 40-character commit (#<40-hex>) in package.json.`,
      ],
      [
        { name: "direct", dependencies: { [KERNEL]: mainSpec } },
        `package.json dependency "${KERNEL}" ("${mainSpec}") is not pinned to a full 40-character commit. Repair: pin "${KERNEL}" to a full 40-character commit (#<40-hex>) in package.json.`,
      ],
    ];
    for (const [manifest, message] of cases)
      expect(() => readPackageKernelPin(JSON.stringify(manifest))).toThrow(
        message,
      );
  });
});

function moveKernelIntoCatalog(root: string, catalogs: Catalogs): void {
  const path = join(root, "package.json");
  const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (typeof manifest !== "object" || manifest === null)
    throw new Error(`${path} is not a JSON object`);
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        ...manifest,
        workspaces: { packages: [], ...catalogs },
        dependencies: { [KERNEL]: "catalog:" },
      },
      null,
      2,
    )}\n`,
  );
}

const bundles = { [bundleOutput]: bundleEntry };

describe("check:bundles reads the kernel Pin through the catalog", () => {
  test(
    "stamps and verifies a bundle with the commit a workspaces.catalog entry pins",
    async () => {
      const root = bundleRepository(folder("catalog-bundles-"), { bundles });
      moveKernelIntoCatalog(root, { catalog: { [KERNEL]: kernelSpec } });
      const built = await runScript(root, "build:bundles");
      expect({ exit: built.exit, stderr: built.stderr }).toEqual({
        exit: 0,
        stderr: "",
      });
      expect(
        readFileSync(join(root, bundleOutput), "utf8").split("\n")[1],
      ).toBe(`// bundle: ${KERNEL}@${pinnedCommit}`);
      expect(await runScript(root, "check:bundles")).toEqual({
        exit: 0,
        stdout: "Verified 1 bundle up to date.\n",
        stderr: "",
      });
    },
    processWatchdog(2),
  );

  test(
    "refuses a non-commit catalog entry and a missing one, naming the catalog entry, and writes nothing",
    async () => {
      const cases: readonly [Catalogs, string][] = [
        [
          { catalog: { [KERNEL]: mainSpec } },
          `bundle_kernel_mismatch: package.json workspaces.catalog["${KERNEL}"] ("${mainSpec}") is not pinned to a full 40-character commit, so no bundle can be stamped.\nRepair: pin "${KERNEL}" to a full 40-character commit (#<40-hex>) in workspaces.catalog of package.json, then run bun install --frozen-lockfile, then bun run build:bundles.\n`,
        ],
        [
          { catalog: {} },
          `bundle_kernel_mismatch: package.json workspaces.catalog["${KERNEL}"] is missing, so no bundle can be stamped.\nRepair: add "${KERNEL}" pinned to a full 40-character commit (#<40-hex>) in workspaces.catalog of package.json, then run bun install --frozen-lockfile, then bun run build:bundles.\n`,
        ],
      ];
      for (const [catalogs, stderr] of cases) {
        const root = bundleRepository(folder("catalog-bundles-"), { bundles });
        moveKernelIntoCatalog(root, catalogs);
        for (const script of ["build:bundles", "check:bundles"] as const)
          expect({ script, run: await runScript(root, script) }).toEqual({
            script,
            run: { exit: 1, stdout: "", stderr },
          });
        expect(existsSync(join(root, bundleOutput))).toBe(false);
      }
    },
    processWatchdog(4),
  );
});

const generatedRow = kernelRowFixture();
const installedKernel = "node_modules/agent-cli-kernel";

async function catalogRepository(catalogEntry: string | undefined) {
  const { destination, request } = generatedRow();
  await bootstrapRow(request);
  const commit = request.kernel.commit;
  const spec = `github:nathanvale/${KERNEL}#${commit}`;
  moveKernelIntoCatalog(destination, {
    catalog:
      catalogEntry === undefined
        ? {}
        : { [KERNEL]: catalogEntry.replace("<commit>", commit) },
  });
  writeFileSync(
    join(destination, "bun.lock"),
    `{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "demo-app",\n      "dependencies": {\n        "${KERNEL}": "catalog:",\n      },\n    },\n  },\n  "catalog": {\n    "${KERNEL}": "${spec}",\n  },\n  "packages": {\n    "${KERNEL}": ["${KERNEL}@github:nathanvale/${KERNEL}#${commit.slice(0, 7)}", {}, "nathanvale-${KERNEL}-${commit.slice(0, 7)}", "sha512-AA=="],\n  },\n}\n`,
  );
  mkdirSync(join(destination, installedKernel), { recursive: true });
  writeFileSync(
    join(destination, installedKernel, ".bun-tag"),
    `nathanvale-${KERNEL}-${commit.slice(0, 7)}`,
  );
  for (const name of readdirSync(join(destination, ".agents/skills"))) {
    const path = join(destination, installedKernel, "skills", name);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "SKILL.md"), "# The full skill\n");
  }
  const checked = await spawnBounded(
    [process.execPath, "test", "tests/pointer-skills.test.ts"],
    { cwd: destination, processGroup: true },
  );
  return { commit, exit: checked.exit, stderr: checked.stderr };
}

describe("the shipped Pointer skill test reads the kernel Pin through the catalog", () => {
  test(
    "passes when a workspaces.catalog entry pins the commit the pointer skills name",
    async () => {
      const { exit } = await catalogRepository(
        `github:nathanvale/${KERNEL}#<commit>`,
      );
      expect(exit).toBe(0);
    },
    processWatchdog(1),
  );

  test(
    "fails naming the catalog entry when it pins no full commit or is missing",
    async () => {
      const cases: readonly [string | undefined, string][] = [
        [
          mainSpec,
          `package.json workspaces.catalog["${KERNEL}"] ("${mainSpec}") is not pinned to a full 40-character commit. Repair: pin "${KERNEL}" to a full 40-character commit (#<40-hex>) in workspaces.catalog of package.json.`,
        ],
        [
          undefined,
          `package.json workspaces.catalog["${KERNEL}"] is missing. Repair: add "${KERNEL}" pinned to a full 40-character commit (#<40-hex>) in workspaces.catalog of package.json.`,
        ],
      ];
      for (const [entry, message] of cases) {
        const { exit, stderr } = await catalogRepository(entry);
        expect(exit).toBe(1);
        expect(stderr).toContain(message);
      }
    },
    processWatchdog(2),
  );
});
