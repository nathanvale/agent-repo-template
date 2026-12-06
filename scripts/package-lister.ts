const globMeta = /[*?[\]{}]/;

type WorkspaceRules = {
  readonly literalIncludes: ReadonlySet<string>;
  readonly globIncludes: readonly Bun.Glob[];
  readonly exclusions: readonly Bun.Glob[];
};

function normalizePattern(raw: string): string {
  let result = raw;
  while (result.startsWith("./")) result = result.slice(2);
  while (result.endsWith("/")) result = result.slice(0, -1);
  return result;
}

function readPatternList(value: unknown, where: string): string[] {
  if (!Array.isArray(value))
    throw new Error(
      `package.json: ${where} must be an array of workspace pattern strings. Repair: write ${where} as an array of strings, such as ["packages/*"].`,
    );
  const patterns: string[] = [];
  for (const item of value) {
    if (typeof item !== "string")
      throw new Error(
        `package.json: ${where} must be an array of workspace pattern strings. Repair: write ${where} as an array of strings, such as ["packages/*"].`,
      );
    patterns.push(item);
  }
  return patterns;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readWorkspacesValue(
  workspaces: unknown,
): readonly string[] | undefined {
  if (workspaces === undefined) return undefined;
  if (Array.isArray(workspaces))
    return readPatternList(workspaces, "workspaces");
  if (!isPlainObject(workspaces))
    throw new Error(
      'package.json: workspaces must be an array or an object with a "packages" array. Repair: write workspaces as ["packages/*"] or { "packages": ["packages/*"] }.',
    );
  const packages = new Map<string, unknown>(Object.entries(workspaces)).get(
    "packages",
  );
  return packages === undefined
    ? undefined
    : readPatternList(packages, "workspaces.packages");
}

function workspacePatterns(
  rootManifest: unknown,
): readonly string[] | undefined {
  if (rootManifest === undefined || rootManifest === null) return undefined;
  if (!isPlainObject(rootManifest))
    throw new Error(
      "package.json must be a JSON object. Repair: write the root manifest as a JSON object.",
    );
  const workspaces = new Map<string, unknown>(Object.entries(rootManifest)).get(
    "workspaces",
  );
  return readWorkspacesValue(workspaces);
}

function trackedPackageFolders(trackedPaths: readonly string[]): Set<string> {
  const folders = new Set<string>();
  for (const rawPath of trackedPaths) {
    const path = normalizePattern(rawPath);
    if (!path.endsWith("/package.json")) continue;
    const folder = path.slice(0, -"/package.json".length);
    if (folder !== "" && folder !== ".") folders.add(folder);
  }
  return folders;
}

function compileWorkspaceRules(patterns: readonly string[]): WorkspaceRules {
  const literalIncludes = new Set<string>();
  const globIncludes: Bun.Glob[] = [];
  const exclusions: Bun.Glob[] = [];

  for (const raw of patterns) {
    if (raw.startsWith("!")) {
      const excluded = normalizePattern(raw.slice(1));
      if (excluded !== "") exclusions.push(new Bun.Glob(excluded));
      continue;
    }
    const included = normalizePattern(raw);
    if (included === "" || included === ".") continue;
    if (globMeta.test(included)) globIncludes.push(new Bun.Glob(included));
    else literalIncludes.add(included);
  }
  return { literalIncludes, globIncludes, exclusions };
}

function matchesWorkspaceRules(folder: string, rules: WorkspaceRules): boolean {
  if (rules.literalIncludes.has(folder)) return true;
  const included = rules.globIncludes.some((glob) => glob.match(folder));
  const excluded = rules.exclusions.some(
    (glob) => glob.match(folder) || glob.match(`${folder}/`),
  );
  return included && !excluded;
}

export function listWorkspacePackages(
  rootManifest: unknown,
  trackedPaths: readonly string[],
): string[] {
  const patterns = workspacePatterns(rootManifest);
  if (patterns === undefined) return ["."];
  const rules = compileWorkspaceRules(patterns);
  return [...trackedPackageFolders(trackedPaths)]
    .filter((folder) => matchesWorkspaceRules(folder, rules))
    .sort();
}

export function isWorkspaceRepository(packages: readonly string[]): boolean {
  return packages.length !== 1 || packages[0] !== ".";
}
