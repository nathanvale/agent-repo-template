import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ownField } from "../../src/repository-settings/settings-definition.ts";

export type GateScope =
  | {
      readonly kind: "pattern";
      readonly gate: string;
      readonly source: string;
      readonly pattern: string;
    }
  | {
      readonly kind: "entry";
      readonly gate: string;
      readonly source: string;
      readonly path: string;
    }
  | {
      readonly kind: "unread";
      readonly gate: string;
      readonly source: string;
      readonly entry: string;
    }
  | { readonly kind: "absent"; readonly source: string };

const repair = "Done when the gate scopes test passes.";

function readJson(root: string, source: string): unknown {
  try {
    return JSON.parse(readFileSync(join(root, source), "utf8"));
  } catch (error) {
    throw new Error(
      `${source} cannot be read as JSON (${error instanceof Error ? error.message : String(error)}), so its gate scope cannot be checked. Repair: make ${source} valid JSON. ${repair}`,
      { cause: error },
    );
  }
}

function field(value: unknown, ...keys: readonly string[]): unknown {
  let current = value;
  for (const key of keys) current = ownField(current, key);
  return current;
}

function texts(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function keysOf(value: unknown): readonly string[] {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.keys(value)
    : [];
}

function patterns(
  gate: string,
  source: string,
  values: readonly string[],
): GateScope[] {
  return values.map((pattern) => ({ kind: "pattern", gate, source, pattern }));
}

function entries(
  gate: string,
  source: string,
  values: readonly string[],
): GateScope[] {
  return values.map((path) => ({ kind: "entry", gate, source, path }));
}

function eslintFileScopes(text: string): GateScope[] {
  const gate = "ESLint";
  const source = "eslint.config.mjs";
  return [...text.matchAll(/\bfiles:\s*\[([^\]]*)\]/g)].flatMap(([, list]) =>
    [
      ...(list ?? "").matchAll(
        /"([^"]*)"|'([^']*)'|([^\s,"'][^,]*?)\s*(?=,|$)/g,
      ),
    ].map(([, double, single, other]): GateScope => {
      const pattern = double ?? single;
      return pattern === undefined
        ? { kind: "unread", gate, source, entry: other ?? "" }
        : { kind: "pattern", gate, source, pattern };
    }),
  );
}

type ScopeReader = (root: string) => GateScope[];

const readers: Readonly<Record<string, ScopeReader>> = {
  "eslint.config.mjs": (root) =>
    eslintFileScopes(readFileSync(join(root, "eslint.config.mjs"), "utf8")),
  ".fallowrc.json": (root) => {
    const config = readJson(root, ".fallowrc.json");
    const zones = field(config, "boundaries", "zones");
    return patterns("Fallow", ".fallowrc.json", [
      ...texts(field(config, "entry")),
      ...texts(field(config, "supportEntry")),
      ...texts(field(config, "ignorePatterns")),
      ...(Array.isArray(zones)
        ? zones.flatMap((zone) => texts(field(zone, "patterns")))
        : []),
    ]);
  },
  ".changeset/config.json": (root) =>
    patterns(
      "Changesets",
      ".changeset/config.json",
      texts(
        field(readJson(root, ".changeset/config.json"), "changedFilePatterns"),
      ),
    ),
  "tsconfig.json": (root) =>
    patterns(
      "TypeScript",
      "tsconfig.json",
      texts(field(readJson(root, "tsconfig.json"), "include")),
    ),
  "recorded-hits/file-size.json": (root) =>
    entries(
      "File size gate",
      "recorded-hits/file-size.json",
      keysOf(readJson(root, "recorded-hits/file-size.json")),
    ),
  "recorded-hits/eslint-suppressions.json": (root) =>
    entries(
      "ESLint",
      "recorded-hits/eslint-suppressions.json",
      keysOf(readJson(root, "recorded-hits/eslint-suppressions.json")),
    ),
  "recorded-hits/fallow-health.json": (root) =>
    entries(
      "Fallow",
      "recorded-hits/fallow-health.json",
      keysOf(
        field(
          readJson(root, "recorded-hits/fallow-health.json"),
          "finding_counts",
        ),
      ),
    ),
  "recorded-hits/fallow-approvals.json": (root) => {
    const approvals = readJson(root, "recorded-hits/fallow-approvals.json");
    return entries(
      "Fallow",
      "recorded-hits/fallow-approvals.json",
      keysOf(approvals).flatMap((kind) =>
        keysOf(field(approvals, kind)).flatMap((key) => {
          const path = key.split(":")[1];
          return path === undefined ? [] : [path];
        }),
      ),
    );
  },
  "recorded-hits/names-check.json": (root) => {
    const hits = field(
      readJson(root, "recorded-hits/names-check.json"),
      "hits",
    );
    return entries(
      "Names check",
      "recorded-hits/names-check.json",
      Array.isArray(hits)
        ? hits.flatMap((hit) => texts([field(hit, "path")]))
        : [],
    );
  },
  "glue-recorded.json": (root) => {
    const hits = field(readJson(root, "glue-recorded.json"), "hits");
    return entries(
      "ESLint",
      "glue-recorded.json",
      Array.isArray(hits)
        ? hits.flatMap((hit) => texts([field(hit, "path")]))
        : [],
    );
  },
};

export const gateScopeSources: readonly string[] = Object.keys(readers);

export function readGateScopes(root: string): GateScope[] {
  return Object.entries(readers).flatMap(([source, read]) =>
    existsSync(join(root, source)) ? read(root) : [{ kind: "absent", source }],
  );
}

export function gateScopeProblems(
  scopes: readonly GateScope[],
  tracked: readonly string[],
): string[] {
  const files = new Set(tracked);
  return scopes.flatMap((scope) => {
    if (scope.kind === "absent")
      return [
        `${scope.source} does not exist, so no gate scope is read from it and the gate that reads it is checked against nothing. Repair: restore ${scope.source}, or register its new name in tests/support/gate-scopes.ts. ${repair}`,
      ];
    if (scope.kind === "unread")
      return [
        `${scope.source} files entry ${JSON.stringify(scope.entry)} is not a string literal, so the gate scopes test cannot read the ${scope.gate} gate's scope from it. Repair: write the entry as a quoted glob in ${scope.source}, or teach the reader in tests/support/gate-scopes.ts its form. ${repair}`,
      ];
    if (scope.kind === "entry")
      return files.has(scope.path)
        ? []
        : [
            `${scope.source} entry ${JSON.stringify(scope.path)} names a file that no longer exists, so it excuses nothing in the ${scope.gate} gate. Repair: remove the entry from ${scope.source}, or move it to the file's new path. ${repair}`,
          ];
    const glob = new Bun.Glob(scope.pattern);
    return tracked.some((path) => glob.match(path))
      ? []
      : [
          `${scope.source} pattern ${JSON.stringify(scope.pattern)} matches no tracked file, so the ${scope.gate} gate checks nothing there and passes. Repair: point the pattern at the files it should check, or remove it from ${scope.source}. ${repair}`,
        ];
  });
}
