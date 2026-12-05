const KERNEL_PACKAGE_NAME = "agent-cli-kernel";
const CATALOG_PREFIX = "catalog:";

export type KernelPinSource =
  | { readonly kind: "dependency" }
  | { readonly kind: "catalog"; readonly location: string };

export type ResolvedKernelPin =
  | {
      readonly status: "resolved";
      readonly value: unknown;
      readonly source: KernelPinSource;
    }
  | {
      readonly status: "missing";
      readonly source: KernelPinSource;
    };

function asRecordMap(value: unknown): Map<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return new Map<string, unknown>(Object.entries(value));
}

function resolveDefaultCatalogEntry(
  packageFields: ReadonlyMap<string, unknown>,
  workspaces: ReadonlyMap<string, unknown> | undefined,
): ResolvedKernelPin {
  const workspacesCatalog = asRecordMap(workspaces?.get("catalog"));
  const workspacesEntry = workspacesCatalog?.get(KERNEL_PACKAGE_NAME);
  if (workspacesEntry !== undefined) {
    return {
      status: "resolved",
      value: workspacesEntry,
      source: { kind: "catalog", location: "workspaces.catalog" },
    };
  }
  const topCatalog = asRecordMap(packageFields.get("catalog"));
  const topEntry = topCatalog?.get(KERNEL_PACKAGE_NAME);
  if (topEntry !== undefined) {
    return {
      status: "resolved",
      value: topEntry,
      source: { kind: "catalog", location: "catalog" },
    };
  }
  const location =
    workspacesCatalog === undefined && topCatalog !== undefined
      ? "catalog"
      : "workspaces.catalog";
  return { status: "missing", source: { kind: "catalog", location } };
}

function resolveNamedCatalogEntry(
  packageFields: ReadonlyMap<string, unknown>,
  workspaces: ReadonlyMap<string, unknown> | undefined,
  catalogName: string,
): ResolvedKernelPin {
  const workspacesCatalogs = asRecordMap(workspaces?.get("catalogs"));
  const workspacesNamed = asRecordMap(workspacesCatalogs?.get(catalogName));
  const workspacesEntry = workspacesNamed?.get(KERNEL_PACKAGE_NAME);
  if (workspacesEntry !== undefined) {
    return {
      status: "resolved",
      value: workspacesEntry,
      source: {
        kind: "catalog",
        location: `workspaces.catalogs.${catalogName}`,
      },
    };
  }
  const topCatalogs = asRecordMap(packageFields.get("catalogs"));
  const topNamed = asRecordMap(topCatalogs?.get(catalogName));
  const topEntry = topNamed?.get(KERNEL_PACKAGE_NAME);
  if (topEntry !== undefined) {
    return {
      status: "resolved",
      value: topEntry,
      source: { kind: "catalog", location: `catalogs.${catalogName}` },
    };
  }
  const location =
    workspacesNamed === undefined &&
    workspacesCatalogs === undefined &&
    topCatalogs !== undefined
      ? `catalogs.${catalogName}`
      : `workspaces.catalogs.${catalogName}`;
  return { status: "missing", source: { kind: "catalog", location } };
}

export function resolveKernelPin(
  packageFields: ReadonlyMap<string, unknown>,
): ResolvedKernelPin {
  const dependencyMap = asRecordMap(packageFields.get("dependencies"));
  const value = dependencyMap?.get(KERNEL_PACKAGE_NAME);
  if (value === undefined) {
    return { status: "missing", source: { kind: "dependency" } };
  }
  if (typeof value === "string" && value.startsWith(CATALOG_PREFIX)) {
    const workspaces = asRecordMap(packageFields.get("workspaces"));
    const catalogName = value.slice(CATALOG_PREFIX.length);
    return catalogName === ""
      ? resolveDefaultCatalogEntry(packageFields, workspaces)
      : resolveNamedCatalogEntry(packageFields, workspaces, catalogName);
  }
  return {
    status: "resolved",
    value,
    source: { kind: "dependency" },
  };
}
