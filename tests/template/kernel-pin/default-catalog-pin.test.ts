import { expect, test } from "bun:test";
import {
  kernelPinRefusalText,
  resolveKernelPin,
} from "../../../scripts/kernel-pin.ts";

const KERNEL = "agent-cli-kernel";
const WORKSPACE_PACKAGES = ["packages/*"];

function commitFrom(seed: number): string {
  const digits = "0123456789abcdef";
  let commit = "";
  for (let index = 0; index < 40; index += 1)
    commit += digits[(seed * 11 + index * 5) % 16];
  return commit;
}

function pinOf(commit: string): string {
  return `github:nathanvale/${KERNEL}#${commit}`;
}

function resolveManifest(manifest: Record<string, unknown>) {
  return resolveKernelPin(new Map(Object.entries(manifest)));
}

type DefaultCatalogPlace = {
  readonly location: string;
  readonly place: (entries: Record<string, unknown>) => Record<string, unknown>;
};

const defaultCatalogPlaces: readonly DefaultCatalogPlace[] = [
  {
    location: "workspaces.catalog",
    place: (entries) => ({
      workspaces: { packages: WORKSPACE_PACKAGES, catalog: entries },
    }),
  },
  {
    location: "workspaces.catalogs.default",
    place: (entries) => ({
      workspaces: {
        packages: WORKSPACE_PACKAGES,
        catalogs: { default: entries },
      },
    }),
  },
  {
    location: "catalog",
    place: (entries) => ({ workspaces: WORKSPACE_PACKAGES, catalog: entries }),
  },
  {
    location: "catalogs.default",
    place: (entries) => ({
      workspaces: WORKSPACE_PACKAGES,
      catalogs: { default: entries },
    }),
  },
];

const defaultSpecifiers = ["catalog:", "catalog:default", "catalog: "];

test("property-style: catalog:default, a blank catalog name and a catalogs.default entry resolve like catalog: in every default catalog place", () => {
  let checked = 0;
  for (const seed of [1, 2, 3, 4, 5]) {
    const commit = commitFrom(seed);
    for (const { location, place } of defaultCatalogPlaces)
      for (const specifier of defaultSpecifiers) {
        const manifest = {
          ...place({ [KERNEL]: pinOf(commit), other: "1.0.0" }),
          dependencies: { [KERNEL]: specifier },
        };
        expect({ specifier, resolved: resolveManifest(manifest) }).toEqual({
          specifier,
          resolved: {
            status: "resolved",
            commit,
            source: { kind: "catalog", location },
          },
        });
        checked += 1;
      }
  }
  expect(checked).toBe(60);
});

test("refuses the kernel listed in both the default catalog and catalogs.default, naming both entries", () => {
  const pairs: readonly [Record<string, unknown>, string, string][] = [
    [
      {
        workspaces: {
          packages: WORKSPACE_PACKAGES,
          catalog: { [KERNEL]: pinOf(commitFrom(1)) },
          catalogs: { default: { [KERNEL]: pinOf(commitFrom(1)) } },
        },
      },
      "workspaces.catalog",
      "workspaces.catalogs.default",
    ],
    [
      {
        workspaces: WORKSPACE_PACKAGES,
        catalog: { [KERNEL]: pinOf(commitFrom(2)) },
        catalogs: { default: { [KERNEL]: pinOf(commitFrom(3)) } },
      },
      "catalog",
      "catalogs.default",
    ],
  ];
  for (const specifier of defaultSpecifiers)
    for (const [catalogs, first, second] of pairs)
      expect(
        resolveManifest({ ...catalogs, dependencies: { [KERNEL]: specifier } }),
      ).toEqual({ status: "duplicated", locations: [first, second] });
});

test("chooses one catalog scope as Bun 1.4.5 does: workspaces when it holds catalog or catalogs, else the top level only when a workspaces key exists", () => {
  const read = (manifest: Record<string, unknown>) =>
    resolveManifest({ ...manifest, dependencies: { [KERNEL]: "catalog:" } });
  expect({
    workspacesScopeHidesTopLevel: read({
      workspaces: { packages: WORKSPACE_PACKAGES, catalogs: { tools: {} } },
      catalog: { [KERNEL]: pinOf(commitFrom(7)) },
    }),
    noWorkspacesKey: read({ catalog: { [KERNEL]: pinOf(commitFrom(8)) } }),
    otherScopeIsNotADuplicate: read({
      workspaces: {
        packages: WORKSPACE_PACKAGES,
        catalog: { [KERNEL]: pinOf(commitFrom(4)) },
      },
      catalogs: { default: { [KERNEL]: pinOf(commitFrom(5)) } },
    }),
    arrayWorkspacesReadsTopLevel: read({
      workspaces: WORKSPACE_PACKAGES,
      catalog: { [KERNEL]: pinOf(commitFrom(9)) },
    }),
  }).toEqual({
    workspacesScopeHidesTopLevel: {
      status: "missing",
      source: { kind: "catalog", location: "workspaces.catalog" },
    },
    noWorkspacesKey: {
      status: "missing",
      source: { kind: "catalog", location: "workspaces.catalog" },
    },
    otherScopeIsNotADuplicate: {
      status: "resolved",
      commit: commitFrom(4),
      source: { kind: "catalog", location: "workspaces.catalog" },
    },
    arrayWorkspacesReadsTopLevel: {
      status: "resolved",
      commit: commitFrom(9),
      source: { kind: "catalog", location: "catalog" },
    },
  });
});

test("a catalogs.default with no kernel entry beside a catalog that has one resolves through the catalog", () => {
  const commit = commitFrom(6);
  expect(
    resolveManifest({
      workspaces: WORKSPACE_PACKAGES,
      catalog: { [KERNEL]: pinOf(commit) },
      catalogs: { default: { other: "1.0.0" } },
      dependencies: { [KERNEL]: "catalog:default" },
    }),
  ).toEqual({
    status: "resolved",
    commit,
    source: { kind: "catalog", location: "catalog" },
  });
});

test("refuses a default catalog Pin when catalogs or catalogs.default is not an object, naming it", () => {
  const commit = commitFrom(7);
  const cases: readonly [Record<string, unknown>, string, unknown][] = [
    [
      {
        workspaces: {
          packages: WORKSPACE_PACKAGES,
          catalog: { [KERNEL]: pinOf(commit) },
          catalogs: [],
        },
      },
      "workspaces.catalogs",
      [],
    ],
    [
      {
        workspaces: WORKSPACE_PACKAGES,
        catalog: { [KERNEL]: pinOf(commit) },
        catalogs: { default: "not-an-object" },
      },
      "catalogs.default",
      "not-an-object",
    ],
  ];
  for (const specifier of defaultSpecifiers)
    for (const [manifest, location, value] of cases)
      expect(
        resolveManifest({ ...manifest, dependencies: { [KERNEL]: specifier } }),
      ).toEqual({ status: "malformed", location, value });
});

test("names the default catalog entry it read when the kernel is missing from it", () => {
  const cases: readonly [Record<string, unknown>, string][] = [
    [{ workspaces: WORKSPACE_PACKAGES }, "catalog"],
    [{ workspaces: { packages: WORKSPACE_PACKAGES } }, "workspaces.catalog"],
    [
      { workspaces: WORKSPACE_PACKAGES, catalog: { other: "1.0.0" } },
      "catalog",
    ],
    [
      {
        workspaces: WORKSPACE_PACKAGES,
        catalogs: { default: { other: "1.0.0" } },
      },
      "catalogs.default",
    ],
  ];
  for (const specifier of defaultSpecifiers)
    for (const [manifest, location] of cases)
      expect(
        resolveManifest({ ...manifest, dependencies: { [KERNEL]: specifier } }),
      ).toEqual({ status: "missing", source: { kind: "catalog", location } });
});

test("property-style: an entry that is not a full commit is invalid, keeps its value and names where it was read", () => {
  const notCommits: readonly unknown[] = [
    `github:nathanvale/${KERNEL}#main`,
    `github:nathanvale/${KERNEL}#${commitFrom(1).slice(0, 7)}`,
    `github:nathanvale/${KERNEL}#${commitFrom(1)}0`,
    `github:nathanvale/${KERNEL}#${commitFrom(1).toUpperCase()}`,
    `#${commitFrom(1)}`,
    `github:nathanvale/${KERNEL}#main#${commitFrom(1)}`,
    "catalog:",
    "",
    42,
    null,
  ];
  for (const value of notCommits) {
    expect(resolveManifest({ dependencies: { [KERNEL]: value } })).toEqual(
      value === "catalog:"
        ? {
            status: "missing",
            source: { kind: "catalog", location: "workspaces.catalog" },
          }
        : { status: "invalid", value, source: { kind: "dependency" } },
    );
    for (const { location, place } of defaultCatalogPlaces)
      expect(
        resolveManifest({
          ...place({ [KERNEL]: value }),
          dependencies: { [KERNEL]: "catalog:" },
        }),
      ).toEqual({
        status: "invalid",
        value,
        source: { kind: "catalog", location },
      });
  }
});

test("malformed dependencies shapes (null, array, string) return malformed with Repair", () => {
  for (const badDependencies of [null, [], "1.0.0"]) {
    const resolved = resolveManifest({ dependencies: badDependencies });
    expect(resolved).toEqual({
      status: "malformed",
      location: "dependencies",
      value: badDependencies,
    });
    if (resolved.status !== "resolved") {
      const refusal = kernelPinRefusalText(resolved);
      expect(refusal.cause).toContain("package.json dependencies");
      expect(refusal.repair).toContain("set dependencies in package.json");
    }
  }
});

test("describes each refusal with the entry it read and a Repair", () => {
  const cases: readonly [Record<string, unknown>, string, string][] = [
    [
      {},
      `package.json dependency "${KERNEL}" is missing`,
      `add "${KERNEL}" pinned to a full 40-character commit (#<40-hex>) in package.json`,
    ],
    [
      { dependencies: { [KERNEL]: `github:nathanvale/${KERNEL}#main` } },
      `package.json dependency "${KERNEL}" ("github:nathanvale/${KERNEL}#main") is not pinned to a full 40-character commit`,
      `pin "${KERNEL}" to a full 40-character commit (#<40-hex>) in package.json`,
    ],
    [
      {
        workspaces: { packages: WORKSPACE_PACKAGES, catalog: {} },
        dependencies: { [KERNEL]: "catalog:" },
      },
      `package.json workspaces.catalog["${KERNEL}"] is missing`,
      `add "${KERNEL}" pinned to a full 40-character commit (#<40-hex>) in workspaces.catalog of package.json`,
    ],
    [
      {
        workspaces: {
          packages: WORKSPACE_PACKAGES,
          catalog: { [KERNEL]: `github:nathanvale/${KERNEL}#main` },
        },
        dependencies: { [KERNEL]: "catalog:" },
      },
      `package.json workspaces.catalog["${KERNEL}"] ("github:nathanvale/${KERNEL}#main") is not pinned to a full 40-character commit`,
      `pin "${KERNEL}" to a full 40-character commit (#<40-hex>) in workspaces.catalog of package.json`,
    ],
    [
      {
        workspaces: { packages: WORKSPACE_PACKAGES, catalogs: [] },
        dependencies: { [KERNEL]: "catalog:kernel" },
      },
      "package.json workspaces.catalogs ([]) must be a JSON object",
      `set workspaces.catalogs in package.json to a JSON object so "${KERNEL}" resolves to a full 40-character commit (#<40-hex>)`,
    ],
    [
      {
        workspaces: 5,
        dependencies: { [KERNEL]: "catalog:" },
      },
      "package.json workspaces (5) must be a JSON object or array",
      `set workspaces in package.json to a JSON object or array so "${KERNEL}" resolves to a full 40-character commit (#<40-hex>)`,
    ],
    [
      {
        workspaces: WORKSPACE_PACKAGES,
        catalog: { [KERNEL]: pinOf(commitFrom(1)) },
        catalogs: { default: { [KERNEL]: pinOf(commitFrom(1)) } },
        dependencies: { [KERNEL]: "catalog:" },
      },
      `package.json lists "${KERNEL}" in both catalog and catalogs.default, which Bun refuses`,
      `keep "${KERNEL}" in only one of catalog and catalogs.default of package.json, pinned to a full 40-character commit (#<40-hex>)`,
    ],
  ];
  for (const [manifest, cause, repair] of cases) {
    const resolved = resolveManifest(manifest);
    if (resolved.status === "resolved")
      throw new Error(
        `${JSON.stringify(manifest)} resolved; expected a refusal`,
      );
    expect(kernelPinRefusalText(resolved)).toEqual({ cause, repair });
  }
});
