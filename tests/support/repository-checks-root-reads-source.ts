import { posix } from "node:path";
import ts from "typescript";
import {
  bindPatternIdentifiers,
  bindingAsJoinBase,
  buildFileScope,
  collectChangesetReaders,
  collectGuardedPrefixIdentifiers,
  collectStringConstants,
  createScope,
  isFactoryCall,
  isFactoryReference,
  isFunctionWithBody,
  isImportMetaDir,
  isImportMetaProperty,
  type JoinResolution,
  type LexicalScope,
  lookupBinding,
  normalizePosix,
  PACKAGE_PREFIX,
  PLACEHOLDER_SEGMENT,
  pathLeavingPackage,
  resolveJoinCall,
  resolveStringExpression,
  type ScopeBinding,
} from "./repository-checks-root-reads-bindings.ts";

const CHANGESET_PROBE_PATH = `.changeset/${PLACEHOLDER_SEGMENT}.md`;

const DIRECT_SUBPATH_READERS = new Set([
  "existsSync",
  "readdirSync",
  "readFileSync",
  "lstatSync",
  "statSync",
]);

export type RootRead =
  | {
      readonly kind: "path";
      readonly file: string;
      readonly line: number;
      readonly path: string;
    }
  | {
      readonly kind: "unknown";
      readonly file: string;
      readonly line: number;
      readonly expression: string;
    };

type FileContext = {
  readonly file: string;
  readonly fileDir: string;
  readonly source: ts.SourceFile;
  readonly constants: ReadonlyMap<string, string>;
  readonly changesetReaders: ReadonlySet<string>;
  readonly guardedPrefixes: ReadonlyMap<string, string>;
  readonly reads: RootRead[];
};

type Visitor = (child: ts.Node, childScope: LexicalScope) => void;

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function pushUnknown(context: FileContext, node: ts.Node, text: string): void {
  context.reads.push({
    kind: "unknown",
    file: context.file,
    line: lineOf(context.source, node),
    expression: text,
  });
}

function pushPath(context: FileContext, node: ts.Node, path: string): void {
  context.reads.push({
    kind: "path",
    file: context.file,
    line: lineOf(context.source, node),
    path,
  });
}

function expressionSnippet(node: ts.Node, source: ts.SourceFile): string {
  const parentText = node.parent.getText(source);
  return parentText.length <= 80 ? parentText : node.getText(source);
}

function recordJoinRead(
  node: ts.CallExpression,
  joined: Extract<JoinResolution, { readonly matched: true }>,
  context: FileContext,
): string | undefined {
  if (joined.base.kind === "metaDir") {
    if (joined.path === undefined) {
      pushUnknown(context, node, node.getText(context.source));
      return undefined;
    }
    const left = pathLeavingPackage(joined.path, []);
    if (left !== undefined) pushPath(context, node, left);
    return joined.path;
  }
  if (joined.path !== undefined && joined.path !== "") {
    pushPath(context, node, joined.path);
    return joined.path;
  }
  const second = node.arguments[1];
  const guarded =
    second !== undefined && ts.isIdentifier(second)
      ? context.guardedPrefixes.get(second.text)
      : undefined;
  if (guarded !== undefined) {
    const path = normalizePosix([guarded, PLACEHOLDER_SEGMENT]);
    pushPath(context, node, path);
    return path;
  }
  pushUnknown(context, node, node.getText(context.source));
  return undefined;
}

function recordModuleSpecifier(
  specifier: string,
  node: ts.Node,
  context: FileContext,
): void {
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) return;
  const left = pathLeavingPackage(context.fileDir, [specifier]);
  if (left !== undefined) pushPath(context, node, left);
}

function isUrlWithImportMeta(
  node: ts.NewExpression,
): { readonly target: ts.Expression } | undefined {
  if (!ts.isIdentifier(node.expression) || node.expression.text !== "URL") {
    return undefined;
  }
  const [target, base] = node.arguments ?? [];
  if (
    target === undefined ||
    base === undefined ||
    !isImportMetaProperty(base, "url")
  ) {
    return undefined;
  }
  return { target };
}

function visitNewExpression(
  node: ts.NewExpression,
  scope: LexicalScope,
  context: FileContext,
  visit: Visitor,
): boolean {
  const matched = isUrlWithImportMeta(node);
  if (matched === undefined) return false;
  const resolved = resolveStringExpression(matched.target, context.constants);
  if (resolved === undefined || resolved.startsWith("file:")) {
    pushUnknown(context, node, node.getText(context.source));
  } else if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(resolved)) {
    const left = pathLeavingPackage(context.fileDir, [resolved]);
    if (left !== undefined) pushPath(context, node, left);
  }
  visit(matched.target, scope);
  return true;
}

function isCreateRequireCall(node: ts.CallExpression): boolean {
  return (
    ts.isIdentifier(node.expression) &&
    node.expression.text === "createRequire" &&
    node.arguments.length === 1 &&
    node.arguments[0] !== undefined &&
    isImportMetaProperty(node.arguments[0], "url")
  );
}

function tryDynamicImportOrRequire(
  node: ts.CallExpression,
  scope: LexicalScope,
  context: FileContext,
  visit: Visitor,
): boolean {
  const isImportOrRequire =
    node.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(node.expression) &&
      (node.expression.text === "require" ||
        lookupBinding(scope, node.expression.text)?.kind === "requireFn"));
  if (!isImportOrRequire) return false;
  const [first] = node.arguments;
  const resolved =
    first === undefined
      ? undefined
      : resolveStringExpression(first, context.constants);
  if (resolved !== undefined) recordModuleSpecifier(resolved, node, context);
  for (const arg of node.arguments) visit(arg, scope);
  return true;
}

function tryChangesetCall(
  node: ts.CallExpression,
  scope: LexicalScope,
  context: FileContext,
  visit: Visitor,
): boolean {
  if (
    !ts.isIdentifier(node.expression) ||
    !context.changesetReaders.has(node.expression.text)
  ) {
    return false;
  }
  let sawRoot = false;
  for (const arg of node.arguments) {
    const isRootArg =
      (ts.isIdentifier(arg) &&
        lookupBinding(scope, arg.text)?.kind === "root") ||
      isFactoryCall(arg, scope);
    if (isRootArg) sawRoot = true;
    else visit(arg, scope);
  }
  if (sawRoot) pushPath(context, node, CHANGESET_PROBE_PATH);
  return true;
}

function trySubpathReaderCall(
  node: ts.CallExpression,
  scope: LexicalScope,
  visit: Visitor,
): boolean {
  if (
    !ts.isIdentifier(node.expression) ||
    !DIRECT_SUBPATH_READERS.has(node.expression.text)
  ) {
    return false;
  }
  const [first, ...rest] = node.arguments;
  if (
    first === undefined ||
    !ts.isIdentifier(first) ||
    lookupBinding(scope, first.text)?.kind !== "subpath"
  ) {
    return false;
  }
  for (const arg of rest) visit(arg, scope);
  return true;
}

function visitCallExpression(
  node: ts.CallExpression,
  scope: LexicalScope,
  context: FileContext,
  visit: Visitor,
): boolean {
  if (isCreateRequireCall(node)) return true;
  if (tryDynamicImportOrRequire(node, scope, context, visit)) return true;
  const joined = resolveJoinCall(
    node,
    scope,
    context.fileDir,
    context.constants,
  );
  if (joined.matched) {
    recordJoinRead(node, joined, context);
    for (const arg of node.arguments.slice(1)) visit(arg, scope);
    return true;
  }
  if (tryChangesetCall(node, scope, context, visit)) return true;
  return trySubpathReaderCall(node, scope, visit);
}

function directInitializerBinding(
  init: ts.Expression,
  scope: LexicalScope,
  fileDir: string,
): ScopeBinding | undefined {
  if (isFactoryReference(init, scope)) return { kind: "factory" };
  if (isImportMetaDir(init)) return { kind: "metaDir", path: fileDir };
  if (ts.isIdentifier(init)) {
    return bindingAsJoinBase(lookupBinding(scope, init.text));
  }
  return undefined;
}

function tryJoinedInitializer(
  name: string,
  init: ts.Expression,
  scope: LexicalScope,
  context: FileContext,
  visit: Visitor,
): boolean {
  if (!ts.isCallExpression(init)) return false;
  const joined = resolveJoinCall(
    init,
    scope,
    context.fileDir,
    context.constants,
  );
  if (!joined.matched) return false;
  const resolvedPath = recordJoinRead(init, joined, context);
  const binding: ScopeBinding =
    resolvedPath !== undefined && resolvedPath !== ""
      ? joined.base.kind === "metaDir"
        ? { kind: "metaDir", path: resolvedPath }
        : { kind: "subpath", path: resolvedPath }
      : { kind: "other" };
  scope.bindings.set(name, binding);
  for (const arg of init.arguments.slice(1)) visit(arg, scope);
  return true;
}

function visitVariableDeclaration(
  node: ts.VariableDeclaration,
  scope: LexicalScope,
  context: FileContext,
  visit: Visitor,
): void {
  if (!ts.isIdentifier(node.name)) {
    bindPatternIdentifiers(node.name, scope);
    if (node.initializer !== undefined) visit(node.initializer, scope);
    return;
  }
  const name = node.name.text;
  const init = node.initializer;
  if (init === undefined) {
    scope.bindings.set(name, { kind: "other" });
    return;
  }
  if (ts.isCallExpression(init) && isCreateRequireCall(init)) {
    scope.bindings.set(name, { kind: "requireFn" });
    return;
  }
  if (ts.isCallExpression(init) && isFactoryCall(init, scope)) {
    scope.bindings.set(name, { kind: "root" });
    for (const arg of init.arguments) visit(arg, scope);
    return;
  }
  const direct = directInitializerBinding(init, scope, context.fileDir);
  if (direct !== undefined) {
    scope.bindings.set(name, direct);
    return;
  }
  if (tryJoinedInitializer(name, init, scope, context, visit)) return;
  scope.bindings.set(name, { kind: "other" });
  visit(init, scope);
}

function visitScopedNode(
  node: ts.Node,
  scope: LexicalScope,
  visit: Visitor,
): boolean {
  if (ts.isBlock(node)) {
    const childScope = createScope(scope);
    for (const stmt of node.statements) visit(stmt, childScope);
    return true;
  }
  if (!isFunctionWithBody(node)) return false;
  const childScope = createScope(scope);
  for (const param of node.parameters) {
    bindPatternIdentifiers(param.name, childScope);
    if (param.initializer !== undefined) visit(param.initializer, childScope);
  }
  if (node.body !== undefined) visit(node.body, childScope);
  return true;
}

function visitMemberOrObjectNode(
  node: ts.Node,
  scope: LexicalScope,
  context: FileContext,
  visit: Visitor,
): boolean {
  if (ts.isPropertyAccessExpression(node)) {
    if (isImportMetaProperty(node, "main")) return true;
    if (isFactoryReference(node, scope)) {
      pushUnknown(context, node, expressionSnippet(node, context.source));
      return true;
    }
    visit(node.expression, scope);
    return true;
  }
  if (ts.isPropertyAssignment(node)) {
    if (ts.isComputedPropertyName(node.name)) {
      visit(node.name.expression, scope);
    }
    visit(node.initializer, scope);
    return true;
  }
  if (ts.isShorthandPropertyAssignment(node)) {
    visit(node.name, scope);
    if (node.objectAssignmentInitializer !== undefined) {
      visit(node.objectAssignmentInitializer, scope);
    }
    return true;
  }
  return false;
}

function visitLeafNode(
  node: ts.Node,
  scope: LexicalScope,
  context: FileContext,
): boolean {
  if (
    ts.isMetaProperty(node) &&
    node.keywordToken === ts.SyntaxKind.ImportKeyword
  ) {
    pushUnknown(context, node, expressionSnippet(node, context.source));
    return true;
  }
  if (!ts.isIdentifier(node)) return false;
  const binding = lookupBinding(scope, node.text);
  if (
    binding !== undefined &&
    binding.kind !== "other" &&
    binding.kind !== "namespace"
  ) {
    pushUnknown(context, node, expressionSnippet(node, context.source));
  }
  return true;
}

function visitModuleNode(node: ts.Node, context: FileContext): boolean {
  if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) {
    return false;
  }
  if (
    node.moduleSpecifier !== undefined &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    recordModuleSpecifier(node.moduleSpecifier.text, node, context);
  }
  return true;
}

function isTypeOnlyNode(node: ts.Node): boolean {
  return (
    ts.isTypeNode(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isInterfaceDeclaration(node)
  );
}

function visitExpressionNode(
  node: ts.Node,
  scope: LexicalScope,
  context: FileContext,
  visit: Visitor,
): boolean {
  if (ts.isVariableDeclaration(node)) {
    visitVariableDeclaration(node, scope, context, visit);
    return true;
  }
  if (ts.isNewExpression(node)) {
    return visitNewExpression(node, scope, context, visit);
  }
  if (ts.isCallExpression(node)) {
    return visitCallExpression(node, scope, context, visit);
  }
  return (
    visitMemberOrObjectNode(node, scope, context, visit) ||
    visitLeafNode(node, scope, context)
  );
}

export function extractRootReadsFromSource(
  file: string,
  text: string,
): readonly RootRead[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const constants = collectStringConstants(source);
  const context: FileContext = {
    file,
    fileDir: posix.dirname(posix.join(PACKAGE_PREFIX, file)),
    source,
    constants,
    changesetReaders: collectChangesetReaders(source),
    guardedPrefixes: collectGuardedPrefixIdentifiers(source, constants),
    reads: [],
  };

  const visit: Visitor = (node, scope) => {
    if (isTypeOnlyNode(node)) return;
    if (visitModuleNode(node, context)) return;
    if (visitScopedNode(node, scope, visit)) return;
    if (visitExpressionNode(node, scope, context, visit)) return;
    ts.forEachChild(node, (child) => visit(child, scope));
  };

  visit(source, buildFileScope(source));
  return context.reads;
}
