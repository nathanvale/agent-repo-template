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

function resolveCatalogPair(
  primary: ReadonlyMap<string, unknown> | undefined,
  primaryLocation: string,
  fallback: ReadonlyMap<string, unknown> | undefined,
  fallbackLocation: string,
  preferFallbackWhenMissing: boolean,
): ResolvedKernelPin {
  const primaryEntry = primary?.get(KERNEL_PACKAGE_NAME);
  if (primaryEntry !== undefined) {
    return {
      status: "resolved",
      value: primaryEntry,
      source: { kind: "catalog", location: primaryLocation },
    };
  }
  const fallbackEntry = fallback?.get(KERNEL_PACKAGE_NAME);
  if (fallbackEntry !== undefined) {
    return {
      status: "resolved",
      value: fallbackEntry,
      source: { kind: "catalog", location: fallbackLocation },
    };
  }
  const location = preferFallbackWhenMissing
    ? fallbackLocation
    : primaryLocation;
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
  if (typeof value !== "string" || !value.startsWith(CATALOG_PREFIX)) {
    return {
      status: "resolved",
      value,
      source: { kind: "dependency" },
    };
  }
  const workspaces = asRecordMap(packageFields.get("workspaces"));
  const catalogName = value.slice(CATALOG_PREFIX.length);
  if (catalogName === "") {
    const workspacesCatalog = asRecordMap(workspaces?.get("catalog"));
    const topCatalog = asRecordMap(packageFields.get("catalog"));
    return resolveCatalogPair(
      workspacesCatalog,
      "workspaces.catalog",
      topCatalog,
      "catalog",
      workspacesCatalog === undefined && topCatalog !== undefined,
    );
  }
  const workspacesCatalogs = asRecordMap(workspaces?.get("catalogs"));
  const workspacesNamed = asRecordMap(workspacesCatalogs?.get(catalogName));
  const topCatalogs = asRecordMap(packageFields.get("catalogs"));
  const topNamed = asRecordMap(topCatalogs?.get(catalogName));
  const preferFallback =
    workspacesNamed === undefined &&
    (topNamed !== undefined ||
      (workspacesCatalogs === undefined && topCatalogs !== undefined));
  return resolveCatalogPair(
    workspacesNamed,
    `workspaces.catalogs.${catalogName}`,
    topNamed,
    `catalogs.${catalogName}`,
    preferFallback,
  );
}
