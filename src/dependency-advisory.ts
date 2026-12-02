const severeLevels = ["critical", "high"] as const;

export type AdvisoryRecord = {
  readonly packageName: string;
  readonly severity: "critical" | "high";
  readonly vulnerableVersions: readonly string[];
  readonly advisoryUrls: readonly string[];
};

export type AdvisoryReport =
  | { readonly kind: "read"; readonly advisories: readonly AdvisoryRecord[] }
  | { readonly kind: "unread"; readonly cause: string };

export type ProgramOutput = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;
};

export type DependencyPath = {
  readonly name: string;
  readonly version: string | null;
  readonly peer: boolean;
  readonly dependents: DependencyPath[];
};

export type DependencyPathReport =
  | { readonly kind: "read"; readonly trees: readonly DependencyPath[] }
  | { readonly kind: "unread"; readonly cause: string };

export type DependencyAdvisoryResult =
  | {
      readonly kind: "advisory";
      readonly packageName: string;
      readonly versions: readonly string[];
      readonly severity: "critical" | "high";
      readonly directDependency: boolean;
      readonly bringsIn: readonly string[];
      readonly advisoryUrls: readonly string[];
      readonly whyCause: string | null;
      readonly message: string;
    }
  | {
      readonly kind: "audit-unavailable";
      readonly cause: string;
      readonly message: string;
    };

function field(record: unknown, key: string): unknown {
  const value: unknown =
    typeof record === "object" && record !== null && Object.hasOwn(record, key)
      ? Reflect.get(record, key)
      : undefined;
  return value;
}

function severeLevel(value: unknown): "critical" | "high" | undefined {
  return severeLevels.find((level) => level === value);
}

function firstLine(text: string): string | undefined {
  return text
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function severeAdvisory(
  packageName: string,
  entries: unknown,
): AdvisoryRecord | undefined {
  if (!Array.isArray(entries)) return undefined;
  const severe = Array.from(entries, (entry: unknown) => ({
    severity: severeLevel(field(entry, "severity")),
    range: field(entry, "vulnerable_versions"),
    url: field(entry, "url"),
  })).filter((entry) => entry.severity !== undefined);
  if (severe.length === 0) return undefined;
  return {
    packageName,
    severity: severe.some((entry) => entry.severity === "critical")
      ? "critical"
      : "high",
    vulnerableVersions: severe.flatMap((entry) =>
      typeof entry.range === "string" ? [entry.range] : [],
    ),
    advisoryUrls: severe.flatMap((entry) =>
      typeof entry.url === "string" ? [entry.url] : [],
    ),
  };
}

function codeUnitOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function stopped(program: string, exitCode: number | null): string {
  return exitCode === null
    ? `${program} stopped before it finished (timed out or killed)`
    : `${program} exited with ${String(exitCode)} and printed nothing`;
}

export function readAdvisoryReport(printed: ProgramOutput): AdvisoryReport {
  const output = {
    stdout: Bun.stripANSI(printed.stdout),
    stderr: Bun.stripANSI(printed.stderr),
    exitCode: printed.exitCode,
  };
  const json = parsedJson(output.stdout.trim());
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    const text = firstLine(output.stdout);
    return {
      kind: "unread",
      cause:
        firstLine(output.stderr) ??
        (text === undefined
          ? stopped("bun audit", output.exitCode)
          : `its output is not a JSON report (${text})`),
    };
  }
  const advisories = Object.keys(json)
    .flatMap((name) => severeAdvisory(name, field(json, name)) ?? [])
    .sort(
      (left, right) =>
        severeLevels.indexOf(left.severity) -
          severeLevels.indexOf(right.severity) ||
        codeUnitOrder(left.packageName, right.packageName),
    );
  return { kind: "read", advisories };
}

const whyLine = /^((?:[│ ] {2})*)[├└]─ (.*)$/u;

function whyNode(label: string): DependencyPath | undefined {
  if (label.startsWith("*")) return undefined;
  const words = label
    .replace(/ \(requires .*\)$/u, "")
    .trim()
    .split(" ");
  const spec = words.at(-1) ?? "";
  const at = spec.indexOf("@", 1);
  const peer = words.slice(0, -1).includes("peer");
  return at === -1
    ? { name: spec, version: null, peer, dependents: [] }
    : {
        name: spec.slice(0, at),
        version: spec.slice(at + 1),
        peer,
        dependents: [],
      };
}

const topLine = /^(@?[^@\s]+)@(\S+)$/u;

function openTree(
  line: string,
  open: DependencyPath[],
): DependencyPath | undefined {
  const tree = topLine.test(line) ? whyNode(line) : undefined;
  if (tree !== undefined || !line.startsWith(" "))
    open.splice(0, open.length, ...(tree === undefined ? [] : [tree]));
  return tree;
}

function addDependent(branch: RegExpExecArray, open: DependencyPath[]): void {
  const depth = (branch[1] ?? "").length / 3 + 1;
  const parent = open[depth - 1];
  const node = whyNode(branch[2] ?? "");
  if (parent === undefined || node === undefined) return;
  parent.dependents.push(node);
  open.splice(depth, open.length - depth, node);
}

export function readDependencyPaths(text: string): readonly DependencyPath[] {
  const trees: DependencyPath[] = [];
  const open: DependencyPath[] = [];
  for (const line of Bun.stripANSI(text).split("\n")) {
    const branch = whyLine.exec(line.replace(/^ {2}/u, ""));
    if (branch !== null) addDependent(branch, open);
    else {
      const tree = openTree(line, open);
      if (tree !== undefined) trees.push(tree);
    }
  }
  return trees;
}

export function readDependencyPathReport(
  printed: ProgramOutput,
): DependencyPathReport {
  if (printed.exitCode === 0)
    return { kind: "read", trees: readDependencyPaths(printed.stdout) };
  return {
    kind: "unread",
    cause:
      firstLine(Bun.stripANSI(printed.stderr)) ??
      firstLine(Bun.stripANSI(printed.stdout)) ??
      stopped("bun why", printed.exitCode),
  };
}

function isProject(node: DependencyPath): boolean {
  return node.version === null || node.version === "workspace";
}

function bringingIn(tree: DependencyPath): readonly DependencyPath[] {
  const direct: DependencyPath[] = [];
  const seen = new Set<DependencyPath>();
  const waiting: DependencyPath[] = [tree];
  for (let node = waiting.shift(); node !== undefined; node = waiting.shift()) {
    if (seen.has(node)) continue;
    seen.add(node);
    const installers = node.dependents.filter((dependent) => !dependent.peer);
    if (installers.some(isProject)) direct.push(node);
    waiting.push(...installers.filter((dependent) => !isProject(dependent)));
  }
  return direct;
}

function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

function vulnerable(tree: DependencyPath, ranges: readonly string[]): boolean {
  return (
    tree.version !== null &&
    ranges.some((range) => {
      try {
        return Bun.semver.satisfies(tree.version ?? "", range);
      } catch {
        return false;
      }
    })
  );
}

function whyFailed(advisory: AdvisoryRecord, cause: string) {
  const name = advisory.packageName;
  return {
    kind: "advisory",
    packageName: name,
    versions: [],
    severity: advisory.severity,
    directDependency: false,
    bringsIn: [],
    advisoryUrls: advisory.advisoryUrls,
    whyCause: cause,
    message: `${name} (${advisory.severity}) is installed, but bun why ${name} failed: ${cause}. Repair: run bun why ${name} in the repository root to see the error, then update the dependency it names.`,
  } as const;
}

function advisoryFinding(
  advisory: AdvisoryRecord,
  why: DependencyPathReport,
): DependencyAdvisoryResult {
  if (why.kind === "unread") return whyFailed(advisory, why.cause);
  const matching = why.trees.filter((tree) =>
    vulnerable(tree, advisory.vulnerableVersions),
  );
  const trees = matching.length > 0 ? matching : why.trees;
  const versions = [...new Set(trees.flatMap((tree) => tree.version ?? []))];
  const bringers = trees.map(bringingIn);
  const directDependency = trees.some((tree, index) =>
    (bringers[index] ?? []).includes(tree),
  );
  const bringsIn = [
    ...new Set(
      bringers
        .flat()
        .flatMap((node) =>
          node.name === advisory.packageName ? [] : [node.name],
        ),
    ),
  ];
  const name = advisory.packageName;
  const subject = [name, ...(versions.length > 0 ? [versions.join(", ")] : [])]
    .join(" ")
    .concat(` (${advisory.severity})`);
  const message = directDependency
    ? `${subject} is a direct dependency${bringsIn.length > 0 ? ` and also comes in through ${listed(bringsIn)}` : ""}. Repair: update ${listed([name, ...bringsIn])} to a patched version.`
    : bringsIn.length > 0
      ? `${subject} comes in through ${listed(bringsIn)}. Repair: update ${listed(bringsIn)}, or override ${name} to a patched version.`
      : `${subject} is installed, but bun why names no direct dependency that brings it in. Repair: run bun why ${name}, then update the dependency it names.`;
  return {
    kind: "advisory",
    packageName: name,
    versions,
    severity: advisory.severity,
    directDependency,
    bringsIn,
    advisoryUrls: advisory.advisoryUrls,
    whyCause: null,
    message,
  };
}

export function advisoryPackages(report: AdvisoryReport): readonly string[] {
  return report.kind === "read"
    ? report.advisories.map((advisory) => advisory.packageName)
    : [];
}

export function dependencyAdvisoryResults(
  report: AdvisoryReport,
  installed: Readonly<Record<string, DependencyPathReport>>,
): readonly DependencyAdvisoryResult[] {
  if (report.kind === "unread")
    return [
      {
        kind: "audit-unavailable",
        cause: report.cause,
        message: `audit unavailable: bun audit could not run: ${report.cause}. Repair: run bun audit in the repository root to see the error (offline: check the connection to the npm registry), then run bun run doctor again.`,
      },
    ];
  return report.advisories.map((advisory) =>
    advisoryFinding(
      advisory,
      Object.hasOwn(installed, advisory.packageName)
        ? (installed[advisory.packageName] ?? { kind: "read", trees: [] })
        : { kind: "read", trees: [] },
    ),
  );
}
