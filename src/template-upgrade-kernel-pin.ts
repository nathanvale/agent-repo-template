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
    }
  | {
      readonly status: "malformed";
      readonly location: string;
      readonly value: unknown;
    };

type RecordField =
  | { readonly status: "absent" }
  | {
      readonly status: "present";
      readonly entries: ReadonlyMap<string, unknown>;
    }
  | { readonly status: "malformed"; readonly value: unknown };

interface CatalogField {
  readonly field: RecordField;
  readonly location: string;
}

type SelectedCatalogContainer =
  | { readonly status: "absent"; readonly location: string }
  | {
      readonly status: "present";
      readonly location: string;
      readonly entries: ReadonlyMap<string, unknown>;
    }
  | {
      readonly status: "malformed";
      readonly location: string;
      readonly value: unknown;
    };

function readRecordField(
  parent: ReadonlyMap<string, unknown> | undefined,
  key: string,
): RecordField {
  if (parent === undefined || !parent.has(key)) {
    return { status: "absent" };
  }
  const value = parent.get(key);
  if (value === undefined) {
    return { status: "absent" };
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { status: "malformed", value };
  }
  return {
    status: "present",
    entries: new Map<string, unknown>(Object.entries(value)),
  };
}

function readWorkspacesField(
  packageFields: ReadonlyMap<string, unknown>,
): RecordField {
  if (!packageFields.has("workspaces")) {
    return { status: "absent" };
  }
  const value = packageFields.get("workspaces");
  if (value === undefined || Array.isArray(value)) {
    return { status: "absent" };
  }
  if (typeof value !== "object" || value === null) {
    return { status: "malformed", value };
  }
  return {
    status: "present",
    entries: new Map<string, unknown>(Object.entries(value)),
  };
}

function selectCatalogContainer(options: {
  readonly primary: CatalogField;
  readonly fallback: CatalogField;
}): SelectedCatalogContainer {
  switch (options.primary.field.status) {
    case "malformed":
      return {
        status: "malformed",
        location: options.primary.location,
        value: options.primary.field.value,
      };
    case "present":
      return {
        status: "present",
        location: options.primary.location,
        entries: options.primary.field.entries,
      };
    case "absent":
      break;
    default: {
      const unhandled: never = options.primary.field;
      return unhandled;
    }
  }
  switch (options.fallback.field.status) {
    case "malformed":
      return {
        status: "malformed",
        location: options.fallback.location,
        value: options.fallback.field.value,
      };
    case "present":
      return {
        status: "present",
        location: options.fallback.location,
        entries: options.fallback.field.entries,
      };
    case "absent":
      return { status: "absent", location: options.primary.location };
    default: {
      const unhandled: never = options.fallback.field;
      return unhandled;
    }
  }
}

function readCatalogEntry(
  container: SelectedCatalogContainer,
): ResolvedKernelPin {
  switch (container.status) {
    case "malformed":
      return {
        status: "malformed",
        location: container.location,
        value: container.value,
      };
    case "absent":
      return {
        status: "missing",
        source: { kind: "catalog", location: container.location },
      };
    case "present": {
      const entry = container.entries.get(KERNEL_PACKAGE_NAME);
      if (entry !== undefined) {
        return {
          status: "resolved",
          value: entry,
          source: { kind: "catalog", location: container.location },
        };
      }
      return {
        status: "missing",
        source: { kind: "catalog", location: container.location },
      };
    }
    default: {
      const unhandled: never = container;
      return unhandled;
    }
  }
}

function resolveNamedCatalogPin(options: {
  readonly workspaces: ReadonlyMap<string, unknown> | undefined;
  readonly packageFields: ReadonlyMap<string, unknown>;
  readonly catalogName: string;
}): ResolvedKernelPin {
  const catalogs = selectCatalogContainer({
    primary: {
      field: readRecordField(options.workspaces, "catalogs"),
      location: "workspaces.catalogs",
    },
    fallback: {
      field: readRecordField(options.packageFields, "catalogs"),
      location: "catalogs",
    },
  });
  switch (catalogs.status) {
    case "malformed":
      return {
        status: "malformed",
        location: catalogs.location,
        value: catalogs.value,
      };
    case "absent":
      return {
        status: "missing",
        source: {
          kind: "catalog",
          location: `${catalogs.location}.${options.catalogName}`,
        },
      };
    case "present": {
      const namedLocation = `${catalogs.location}.${options.catalogName}`;
      const namedField = readRecordField(catalogs.entries, options.catalogName);
      switch (namedField.status) {
        case "malformed":
          return {
            status: "malformed",
            location: namedLocation,
            value: namedField.value,
          };
        case "absent":
          return {
            status: "missing",
            source: { kind: "catalog", location: namedLocation },
          };
        case "present":
          return readCatalogEntry({
            status: "present",
            location: namedLocation,
            entries: namedField.entries,
          });
        default: {
          const unhandled: never = namedField;
          return unhandled;
        }
      }
    }
    default: {
      const unhandled: never = catalogs;
      return unhandled;
    }
  }
}

export function resolveKernelPin(
  packageFields: ReadonlyMap<string, unknown>,
): ResolvedKernelPin {
  const dependenciesField = readRecordField(packageFields, "dependencies");
  const value =
    dependenciesField.status === "present"
      ? dependenciesField.entries.get(KERNEL_PACKAGE_NAME)
      : undefined;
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
  const workspacesField = readWorkspacesField(packageFields);
  if (workspacesField.status === "malformed") {
    return {
      status: "malformed",
      location: "workspaces",
      value: workspacesField.value,
    };
  }
  const workspaces =
    workspacesField.status === "present" ? workspacesField.entries : undefined;
  const catalogName = value.slice(CATALOG_PREFIX.length);
  if (catalogName === "") {
    return readCatalogEntry(
      selectCatalogContainer({
        primary: {
          field: readRecordField(workspaces, "catalog"),
          location: "workspaces.catalog",
        },
        fallback: {
          field: readRecordField(packageFields, "catalog"),
          location: "catalog",
        },
      }),
    );
  }
  return resolveNamedCatalogPin({ workspaces, packageFields, catalogName });
}
