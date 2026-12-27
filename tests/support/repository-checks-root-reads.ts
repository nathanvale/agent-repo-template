import { readFileSync } from "node:fs";
import { posix } from "node:path";
import ts from "typescript";
import { jsonObject } from "./turbo-fixture.ts";

const TURBO_EXTENDS = "$TURBO_EXTENDS$";
const TURBO_DEFAULT = "$TURBO_DEFAULT$";
const TURBO_ROOT_PREFIX = "$TURBO_ROOT$/";
const PLACEHOLDER_SEGMENT = "probe";
const CHANGESET_PROBE_PATH = `.changeset/${PLACEHOLDER_SEGMENT}.md`;

export type TurboInputsConfig = {
  readonly rootTestInputs: readonly string[];
  readonly packageTestInputs: readonly string[];
  readonly globalDependencies: readonly string[];
};

type RootBinding =
  | { readonly kind: "root" }
  | { readonly kind: "subpath"; readonly path: string };

type RootRead =
  | { readonly kind: "path"; readonly file: string; readonly path: string }
  | {
      readonly kind: "unknown";
      readonly file: string;
      readonly expression: string;
    };

type JoinResolution =
  | { readonly matched: false }
  | { readonly matched: true; readonly path: string | undefined };

type SourceContext = {
  readonly file: string;
  readonly source: ts.SourceFile;
  readonly constants: ReadonlyMap<string, string>;
  readonly changesetReaders: ReadonlySet<string>;
  readonly guardedPrefixes: ReadonlyMap<string, string>;
  readonly rootVars: ReadonlyMap<string, RootBinding>;
};

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function readJsonObject(file: string): Record<string, unknown> {
  return jsonObject(JSON.parse(readFileSync(file, "utf8")));
}

export function readTurboInputs(
  rootTurboPath: string,
  packageTurboPath: string,
): TurboInputsConfig {
  const rootConfig = readJsonObject(rootTurboPath);
  const packageConfig = readJsonObject(packageTurboPath);
  const rootTest = jsonObject(jsonObject(rootConfig.tasks).test);
  const packageTest = jsonObject(jsonObject(packageConfig.tasks).test);
  return {
    rootTestInputs: stringArray(rootTest.inputs),
    packageTestInputs: stringArray(packageTest.inputs),
    globalDependencies: stringArray(rootConfig.globalDependencies),
  };
}

function normalizePosix(segments: readonly string[]): string {
  const joined = segments.filter((segment) => segment !== "").join("/");
  if (joined === "") return "";
  const normalized = posix.normalize(joined).replace(/^\/+/, "");
  return normalized === "." ? "" : normalized;
}

function resolveStringExpression(
  node: ts.Expression,
  constants: ReadonlyMap<string, string>,
): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isIdentifier(node)) {
    return constants.get(node.text);
  }
  if (ts.isTemplateExpression(node)) {
    let result = node.head.text;
    for (const span of node.templateSpans) {
      const value = resolveStringExpression(span.expression, constants);
      if (value === undefined) return undefined;
      result += value + span.literal.text;
    }
    return result;
  }
  return undefined;
}

function collectStringConstants(
  source: ts.SourceFile,
): ReadonlyMap<string, string> {
  const constants = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      const resolved = resolveStringExpression(node.initializer, constants);
      if (resolved !== undefined) constants.set(node.name.text, resolved);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return constants;
}

function functionDelegatesToReader(
  fn: ts.FunctionDeclaration,
  readers: ReadonlySet<string>,
): boolean {
  if (fn.body === undefined) return false;
  const paramNames = new Set(
    fn.parameters
      .map((param) =>
        ts.isIdentifier(param.name) ? param.name.text : undefined,
      )
      .filter((name): name is string => name !== undefined),
  );
  let delegates = false;
  const scan = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      readers.has(node.expression.text) &&
      node.arguments.some(
        (arg) => ts.isIdentifier(arg) && paramNames.has(arg.text),
      )
    ) {
      delegates = true;
    }
    ts.forEachChild(node, scan);
  };
  scan(fn.body);
  return delegates;
}

function collectChangesetReaders(source: ts.SourceFile): ReadonlySet<string> {
  const readers = new Set<string>(["readChangesets"]);
  let changed = true;
  while (changed) {
    changed = false;
    const visit = (node: ts.Node): void => {
      if (
        ts.isFunctionDeclaration(node) &&
        node.name !== undefined &&
        !readers.has(node.name.text) &&
        functionDelegatesToReader(node, readers)
      ) {
        readers.add(node.name.text);
        changed = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return readers;
}

function isPathJoinCallee(callee: ts.Expression): boolean {
  if (ts.isIdentifier(callee)) {
    return callee.text === "join" || callee.text === "resolve";
  }
  if (ts.isPropertyAccessExpression(callee)) {
    return callee.name.text === "join" || callee.name.text === "resolve";
  }
  return false;
}

function isRepositoryRootCall(node: ts.Expression): boolean {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "repositoryRoot"
  );
}

function joinBaseBinding(
  first: ts.Expression,
  rootVars: ReadonlyMap<string, RootBinding>,
): RootBinding | undefined {
  if (ts.isIdentifier(first)) return rootVars.get(first.text);
  if (isRepositoryRootCall(first)) return { kind: "root" };
  return undefined;
}

function resolveJoinCall(
  call: ts.CallExpression,
  rootVars: ReadonlyMap<string, RootBinding>,
  constants: ReadonlyMap<string, string>,
): JoinResolution {
  const [first, ...rest] = call.arguments;
  if (!isPathJoinCallee(call.expression) || first === undefined) {
    return { matched: false };
  }
  const base = joinBaseBinding(first, rootVars);
  if (base === undefined) return { matched: false };
  const segments: string[] = base.kind === "subpath" ? [base.path] : [];
  for (const arg of rest) {
    const resolved = resolveStringExpression(arg, constants);
    if (resolved !== undefined) {
      segments.push(resolved);
    } else if (segments.length > 0) {
      segments.push(PLACEHOLDER_SEGMENT);
    } else {
      return { matched: true, path: undefined };
    }
  }
  return { matched: true, path: normalizePosix(segments) };
}

function collectGuardedPrefixIdentifiers(
  source: ts.SourceFile,
  constants: ReadonlyMap<string, string>,
): ReadonlyMap<string, string> {
  const guarded = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "startsWith" &&
      ts.isIdentifier(node.expression.expression) &&
      node.arguments.length === 1
    ) {
      const [arg] = node.arguments;
      const prefix =
        arg === undefined ? undefined : resolveStringExpression(arg, constants);
      if (prefix !== undefined) {
        guarded.set(node.expression.expression.text, prefix);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return guarded;
}

function collectRootBindings(
  source: ts.SourceFile,
  constants: ReadonlyMap<string, string>,
): ReadonlyMap<string, RootBinding> {
  const rootVars = new Map<string, RootBinding>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      ts.isCallExpression(node.initializer)
    ) {
      if (isRepositoryRootCall(node.initializer)) {
        rootVars.set(node.name.text, { kind: "root" });
      } else {
        const joined = resolveJoinCall(node.initializer, rootVars, constants);
        if (joined.matched && joined.path !== undefined && joined.path !== "") {
          rootVars.set(node.name.text, { kind: "subpath", path: joined.path });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return rootVars;
}

function readFromJoinCall(
  node: ts.CallExpression,
  joined: Extract<JoinResolution, { readonly matched: true }>,
  context: SourceContext,
): RootRead {
  if (joined.path !== undefined && joined.path !== "") {
    return { kind: "path", file: context.file, path: joined.path };
  }
  const second = node.arguments[1];
  const guarded =
    second !== undefined && ts.isIdentifier(second)
      ? context.guardedPrefixes.get(second.text)
      : undefined;
  if (guarded !== undefined) {
    return {
      kind: "path",
      file: context.file,
      path: normalizePosix([guarded, PLACEHOLDER_SEGMENT]),
    };
  }
  return {
    kind: "unknown",
    file: context.file,
    expression: node.getText(context.source),
  };
}

function readFromRootConsumer(
  node: ts.CallExpression,
  context: SourceContext,
): RootRead | undefined {
  const usesRootArg = node.arguments.some(
    (arg) =>
      (ts.isIdentifier(arg) &&
        context.rootVars.get(arg.text)?.kind === "root") ||
      isRepositoryRootCall(arg),
  );
  if (!usesRootArg) return undefined;
  if (
    ts.isIdentifier(node.expression) &&
    context.changesetReaders.has(node.expression.text)
  ) {
    return { kind: "path", file: context.file, path: CHANGESET_PROBE_PATH };
  }
  return {
    kind: "unknown",
    file: context.file,
    expression: node.getText(context.source),
  };
}

function extractRootReadsFromSource(
  file: string,
  text: string,
): readonly RootRead[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const constants = collectStringConstants(source);
  const context: SourceContext = {
    file,
    source,
    constants,
    changesetReaders: collectChangesetReaders(source),
    guardedPrefixes: collectGuardedPrefixIdentifiers(source, constants),
    rootVars: collectRootBindings(source, constants),
  };
  const reads: RootRead[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const joined = resolveJoinCall(node, context.rootVars, context.constants);
      if (joined.matched) {
        reads.push(readFromJoinCall(node, joined, context));
        return;
      }
      const consumed = readFromRootConsumer(node, context);
      if (consumed !== undefined) {
        reads.push(consumed);
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reads;
}

function rootPathCoveredBy(
  rootPath: string,
  packageTestInputs: readonly string[],
  globalDependencies: readonly string[],
): boolean {
  const rootPatterns = packageTestInputs
    .filter((entry) => entry.startsWith(TURBO_ROOT_PREFIX))
    .map((entry) => entry.slice(TURBO_ROOT_PREFIX.length));
  for (const pattern of [...rootPatterns, ...globalDependencies]) {
    if (new Bun.Glob(pattern).match(rootPath)) return true;
    if (
      pattern.endsWith("/**") &&
      rootPath === pattern.slice(0, -"/**".length)
    ) {
      return true;
    }
  }
  return (
    rootPath.startsWith("node_modules/") &&
    globalDependencies.includes("bun.lock")
  );
}

export function rootReadProblems(
  files: ReadonlyMap<string, string>,
  config: TurboInputsConfig,
): string[] {
  const problems: string[] = [];
  if (config.packageTestInputs[0] !== TURBO_EXTENDS) {
    problems.push(
      `packages/repository-checks/turbo.json tasks.test.inputs must start with ${TURBO_EXTENDS} so it inherits ${TURBO_DEFAULT} from root turbo.json.`,
    );
  }
  if (!config.rootTestInputs.includes(TURBO_DEFAULT)) {
    problems.push(
      `root turbo.json tasks.test.inputs must include ${TURBO_DEFAULT}.`,
    );
  }
  for (const [file, text] of files) {
    for (const read of extractRootReadsFromSource(file, text)) {
      if (read.kind === "unknown") {
        problems.push(
          `${read.file} passes repositoryRoot() to unrecognized expression ${read.expression}, so its root input cannot be verified.`,
        );
      } else if (
        !rootPathCoveredBy(
          read.path,
          config.packageTestInputs,
          config.globalDependencies,
        )
      ) {
        problems.push(
          `${read.file} reads root path "${read.path}", which matches neither packages/repository-checks/turbo.json tasks.test.inputs nor root turbo.json globalDependencies.`,
        );
      }
    }
  }
  return problems;
}
