import { posix } from "node:path";
import ts from "typescript";

export const PACKAGE_PREFIX = "packages/repository-checks";
export const PLACEHOLDER_SEGMENT = "probe";

export type ScopeBinding =
  | { readonly kind: "factory" }
  | { readonly kind: "namespace" }
  | { readonly kind: "requireFn" }
  | { readonly kind: "root" }
  | { readonly kind: "subpath"; readonly path: string }
  | { readonly kind: "metaDir"; readonly path: string }
  | { readonly kind: "other" };

export type LexicalScope = {
  readonly bindings: Map<string, ScopeBinding>;
  readonly parent: LexicalScope | undefined;
};

export type FunctionWithBody =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration;

export function isFunctionWithBody(node: ts.Node): node is FunctionWithBody {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node)
  );
}

export function createScope(parent?: LexicalScope): LexicalScope {
  return { bindings: new Map<string, ScopeBinding>(), parent };
}

export function lookupBinding(
  scope: LexicalScope,
  name: string,
): ScopeBinding | undefined {
  let current: LexicalScope | undefined = scope;
  while (current !== undefined) {
    const found = current.bindings.get(name);
    if (found !== undefined) return found;
    current = current.parent;
  }
  return undefined;
}

export function bindPatternIdentifiers(
  pattern: ts.BindingName,
  scope: LexicalScope,
): void {
  if (ts.isIdentifier(pattern)) {
    scope.bindings.set(pattern.text, { kind: "other" });
    return;
  }
  for (const element of pattern.elements) {
    if (!ts.isOmittedExpression(element)) {
      bindPatternIdentifiers(element.name, scope);
    }
  }
}

export function resolveStringExpression(
  node: ts.Expression,
  constants: ReadonlyMap<string, string>,
): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isIdentifier(node)) return constants.get(node.text);
  if (!ts.isTemplateExpression(node)) return undefined;
  let result = node.head.text;
  for (const span of node.templateSpans) {
    const value = resolveStringExpression(span.expression, constants);
    if (value === undefined) return undefined;
    result += value + span.literal.text;
  }
  return result;
}

export function collectStringConstants(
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

export function collectGuardedPrefixIdentifiers(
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

function collectImportedNames(
  source: ts.SourceFile,
  exportedName: string,
): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const spec of bindings.elements) {
          if ((spec.propertyName ?? spec.name).text === exportedName) {
            names.add(spec.name.text);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

function isDirectReaderArgument(
  node: ts.Identifier,
  readers: ReadonlySet<string>,
): boolean {
  return (
    ts.isCallExpression(node.parent) &&
    ts.isIdentifier(node.parent.expression) &&
    readers.has(node.parent.expression.text) &&
    node.parent.arguments.includes(node)
  );
}

function isNonValueIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  return (
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isPropertyAssignment(parent) && parent.name === node) ||
    (ts.isVariableDeclaration(parent) && parent.name === node) ||
    (ts.isParameter(parent) && parent.name === node) ||
    ts.isTypeNode(parent)
  );
}

function shadowedByParams(
  node: FunctionWithBody,
  shadowed: ReadonlySet<string>,
): Set<string> {
  const next = new Set(shadowed);
  for (const param of node.parameters) {
    if (ts.isIdentifier(param.name)) next.add(param.name.text);
  }
  return next;
}

function classifyParamIdentifier(
  node: ts.Identifier,
  paramNames: ReadonlySet<string>,
  shadowed: ReadonlySet<string>,
  readers: ReadonlySet<string>,
  delegated: Set<string>,
  escaped: Set<string>,
): void {
  if (
    !paramNames.has(node.text) ||
    shadowed.has(node.text) ||
    isNonValueIdentifier(node)
  ) {
    return;
  }
  if (isDirectReaderArgument(node, readers)) delegated.add(node.text);
  else escaped.add(node.text);
}

function functionDelegatesOnlyToReaders(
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
  if (paramNames.size === 0) return false;
  const delegated = new Set<string>();
  const escaped = new Set<string>();
  const scan = (node: ts.Node, shadowed: ReadonlySet<string>): void => {
    if (ts.isTypeNode(node)) return;
    if (isFunctionWithBody(node) && node !== fn) {
      const next = shadowedByParams(node, shadowed);
      ts.forEachChild(node, (child) => scan(child, next));
      return;
    }
    if (ts.isIdentifier(node)) {
      classifyParamIdentifier(
        node,
        paramNames,
        shadowed,
        readers,
        delegated,
        escaped,
      );
    }
    ts.forEachChild(node, (child) => scan(child, shadowed));
  };
  scan(fn.body, new Set());
  return delegated.size === paramNames.size && escaped.size === 0;
}

export function collectChangesetReaders(
  source: ts.SourceFile,
): ReadonlySet<string> {
  const readers = collectImportedNames(source, "readChangesets");
  readers.add("readChangesets");
  let changed = true;
  while (changed) {
    changed = false;
    const visit = (node: ts.Node): void => {
      if (
        ts.isFunctionDeclaration(node) &&
        node.name !== undefined &&
        !readers.has(node.name.text) &&
        functionDelegatesOnlyToReaders(node, readers)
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

export function buildFileScope(source: ts.SourceFile): LexicalScope {
  const scope = createScope();
  for (const name of collectImportedNames(source, "repositoryRoot")) {
    scope.bindings.set(name, { kind: "factory" });
  }
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const bindings = node.importClause?.namedBindings;
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
        scope.bindings.set(bindings.name.text, { kind: "namespace" });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return scope;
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

export function isImportMetaProperty(node: ts.Node, property: string): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
    node.name.text === property
  );
}

export function isImportMetaDir(node: ts.Node): boolean {
  return (
    isImportMetaProperty(node, "dir") || isImportMetaProperty(node, "dirname")
  );
}

export function isFactoryReference(
  node: ts.Expression,
  scope: LexicalScope,
): boolean {
  if (ts.isIdentifier(node)) {
    return lookupBinding(scope, node.text)?.kind === "factory";
  }
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    lookupBinding(scope, node.expression.text)?.kind === "namespace" &&
    node.name.text === "repositoryRoot"
  );
}

export function isFactoryCall(
  node: ts.Expression,
  scope: LexicalScope,
): boolean {
  return (
    ts.isCallExpression(node) && isFactoryReference(node.expression, scope)
  );
}

export type JoinBase =
  | { readonly kind: "root" }
  | { readonly kind: "subpath"; readonly path: string }
  | { readonly kind: "metaDir"; readonly path: string };

export type JoinResolution =
  | { readonly matched: false }
  | {
      readonly matched: true;
      readonly base: JoinBase;
      readonly path: string | undefined;
    };

export function normalizePosix(segments: readonly string[]): string {
  const joined = segments.filter((segment) => segment !== "").join("/");
  if (joined === "") return "";
  const normalized = posix.normalize(joined).replace(/^\/+/, "");
  return normalized === "." ? "" : normalized;
}

export function pathLeavingPackage(
  baseDir: string,
  segments: readonly string[],
): string | undefined {
  const resolved = posix.normalize(posix.join(baseDir, ...segments));
  if (
    resolved === PACKAGE_PREFIX ||
    resolved.startsWith(`${PACKAGE_PREFIX}/`)
  ) {
    return undefined;
  }
  return resolved.replace(/^\/+/, "");
}

export function bindingAsJoinBase(
  binding: ScopeBinding | undefined,
): JoinBase | undefined {
  if (binding === undefined) return undefined;
  if (
    binding.kind === "root" ||
    binding.kind === "subpath" ||
    binding.kind === "metaDir"
  ) {
    return binding;
  }
  return undefined;
}

function joinBaseOf(
  first: ts.Expression,
  scope: LexicalScope,
  fileDir: string,
): JoinBase | undefined {
  if (isFactoryCall(first, scope)) return { kind: "root" };
  if (isImportMetaDir(first)) return { kind: "metaDir", path: fileDir };
  return ts.isIdentifier(first)
    ? bindingAsJoinBase(lookupBinding(scope, first.text))
    : undefined;
}

export function resolveJoinCall(
  call: ts.CallExpression,
  scope: LexicalScope,
  fileDir: string,
  constants: ReadonlyMap<string, string>,
): JoinResolution {
  const [first, ...rest] = call.arguments;
  if (!isPathJoinCallee(call.expression) || first === undefined) {
    return { matched: false };
  }
  const base = joinBaseOf(first, scope, fileDir);
  if (base === undefined) return { matched: false };
  const segments: string[] = base.kind === "root" ? [] : [base.path];
  for (const arg of rest) {
    const resolved = resolveStringExpression(arg, constants);
    if (resolved !== undefined) {
      segments.push(resolved);
    } else if (segments.length > 0 && base.kind !== "metaDir") {
      segments.push(PLACEHOLDER_SEGMENT);
    } else {
      return { matched: true, base, path: undefined };
    }
  }
  return { matched: true, base, path: normalizePosix(segments) };
}
