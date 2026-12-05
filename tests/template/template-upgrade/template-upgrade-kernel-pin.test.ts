import { expect, test } from "bun:test";
import {
  type KernelPinSource,
  resolveKernelPin,
} from "../../../src/template-upgrade-kernel-pin.ts";
import { trialBase } from "../../support/kernel-sibling.ts";

const DEFAULT_KERNEL_PIN = `github:nathanvale/agent-cli-kernel#${trialBase}`;
const WORKSPACE_PACKAGES = ["packages/*"];
const DEFAULT_CATALOG_DEP = { "agent-cli-kernel": "catalog:" };
const KERNEL_CATALOG_DEP = { "agent-cli-kernel": "catalog:kernel" };

function resolveManifest(manifest: Record<string, unknown>) {
  return resolveKernelPin(new Map(Object.entries(manifest)));
}

test("property-style: classifies malformed catalog containers across all non-object JSON values", () => {
  const topCatalog = { "agent-cli-kernel": DEFAULT_KERNEL_PIN };
  const topCatalogs = { kernel: topCatalog };
  for (const bad of ["not-an-object", [], 5, null, true]) {
    const cases: readonly [Record<string, unknown>, string][] = [
      [
        {
          workspaces: { packages: WORKSPACE_PACKAGES, catalog: bad },
          catalog: topCatalog,
          dependencies: DEFAULT_CATALOG_DEP,
        },
        "workspaces.catalog",
      ],
      [
        {
          workspaces: { packages: WORKSPACE_PACKAGES, catalogs: bad },
          catalogs: topCatalogs,
          dependencies: KERNEL_CATALOG_DEP,
        },
        "workspaces.catalogs",
      ],
      [
        {
          workspaces: {
            packages: WORKSPACE_PACKAGES,
            catalogs: { kernel: bad },
          },
          catalogs: topCatalogs,
          dependencies: KERNEL_CATALOG_DEP,
        },
        "workspaces.catalogs.kernel",
      ],
      [
        {
          workspaces: WORKSPACE_PACKAGES,
          catalog: bad,
          dependencies: DEFAULT_CATALOG_DEP,
        },
        "catalog",
      ],
      [
        {
          workspaces: WORKSPACE_PACKAGES,
          catalogs: bad,
          dependencies: KERNEL_CATALOG_DEP,
        },
        "catalogs",
      ],
      [
        {
          workspaces: WORKSPACE_PACKAGES,
          catalogs: { kernel: bad },
          dependencies: KERNEL_CATALOG_DEP,
        },
        "catalogs.kernel",
      ],
    ];
    for (const [manifest, location] of cases) {
      expect(resolveManifest(manifest)).toEqual({
        status: "malformed",
        location,
        value: bad,
      });
    }
  }
  for (const bad of ["not-an-object", 5, null, true]) {
    expect(
      resolveManifest({
        workspaces: bad,
        catalog: topCatalog,
        dependencies: DEFAULT_CATALOG_DEP,
      }),
    ).toEqual({ status: "malformed", location: "workspaces", value: bad });
  }
});

test("classifies missing catalog entries for declared workspaces and top-level containers", () => {
  const cases: readonly [Record<string, unknown>, KernelPinSource][] = [
    [{}, { kind: "dependency" }],
    [{ dependencies: {} }, { kind: "dependency" }],
    [
      { workspaces: WORKSPACE_PACKAGES, dependencies: DEFAULT_CATALOG_DEP },
      { kind: "catalog", location: "workspaces.catalog" },
    ],
    [
      {
        workspaces: { packages: WORKSPACE_PACKAGES, catalog: {} },
        dependencies: DEFAULT_CATALOG_DEP,
      },
      { kind: "catalog", location: "workspaces.catalog" },
    ],
    [
      {
        workspaces: WORKSPACE_PACKAGES,
        catalog: {},
        dependencies: DEFAULT_CATALOG_DEP,
      },
      { kind: "catalog", location: "catalog" },
    ],
    [
      {
        workspaces: { packages: WORKSPACE_PACKAGES, catalogs: {} },
        dependencies: KERNEL_CATALOG_DEP,
      },
      { kind: "catalog", location: "workspaces.catalogs.kernel" },
    ],
    [
      {
        workspaces: WORKSPACE_PACKAGES,
        catalogs: {},
        dependencies: KERNEL_CATALOG_DEP,
      },
      { kind: "catalog", location: "catalogs.kernel" },
    ],
  ];
  for (const [manifest, expectedSource] of cases) {
    expect(resolveManifest(manifest)).toEqual({
      status: "missing",
      source: expectedSource,
    });
  }
});
