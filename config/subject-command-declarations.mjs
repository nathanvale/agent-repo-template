const kernelCommandCallees = new Set(["command", "changing"]);

const specifierReaders = {
  Literal: (node) => (typeof node.value === "string" ? node.value : undefined),
  TemplateLiteral: (node) =>
    node.expressions.length === 0 ? node.quasis[0].value.cooked : undefined,
};
export const staticModuleSpecifier = (node) =>
  node ? specifierReaders[node.type]?.(node) : undefined;

const importedName = (spec) => spec.imported.name ?? spec.imported.value;
const isNamedKernelCommand = (spec) =>
  spec.type === "ImportSpecifier" &&
  kernelCommandCallees.has(importedName(spec));
const isValueKernelImport = (decl) =>
  decl.importKind !== "type" && decl.source.value === "agent-cli-kernel";
const isKernelImportDef = (def) =>
  def.type === "ImportBinding" &&
  def.node.importKind !== "type" &&
  isValueKernelImport(def.parent);
const isNamedKernelImportDef = (def) =>
  isKernelImportDef(def) && isNamedKernelCommand(def.node);
const isKernelNamespaceImportDef = (def) =>
  isKernelImportDef(def) && def.node.type === "ImportNamespaceSpecifier";

const unwrappedTypes = new Set([
  "AwaitExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
]);

function unwrapExpression(node) {
  let current = node;
  while (current && unwrappedTypes.has(current.type)) {
    current =
      current.type === "AwaitExpression"
        ? current.argument
        : current.expression;
  }
  return current;
}

const isKernelImportExpression = (node) =>
  node?.type === "ImportExpression" &&
  staticModuleSpecifier(node.source) === "agent-cli-kernel";
const staticKeyName = (key) =>
  key.type === "Identifier"
    ? key.name
    : typeof key.value === "string"
      ? key.value
      : undefined;
const staticPropertyName = (prop) =>
  prop.type === "Property" && !prop.computed
    ? staticKeyName(prop.key)
    : undefined;

function resolveVariable(scope, name) {
  for (let current = scope; current !== null; current = current.upper) {
    const found = current.set.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
}

const isObjectPatternProp = (parent, current) =>
  parent.type === "Property" &&
  parent.value === current &&
  parent.parent?.type === "ObjectPattern";
const objectPatternStep = (prop) => {
  const key = staticPropertyName(prop);
  return key === undefined
    ? undefined
    : { next: prop.parent, step: { kind: "property", key } };
};
const arrayPatternStep = (pattern, current) => {
  const index = pattern.elements.indexOf(current);
  return index === -1
    ? undefined
    : { next: pattern, step: { kind: "index", index } };
};
const patternStep = (parent, current) =>
  isObjectPatternProp(parent, current)
    ? objectPatternStep(parent)
    : parent.type === "ArrayPattern"
      ? arrayPatternStep(parent, current)
      : undefined;
function stepUpBinding(current) {
  const parent = current.parent;
  if (!parent) return undefined;
  if (parent.type === "AssignmentPattern" && parent.left === current)
    return { next: parent };
  return patternStep(parent, current);
}
function bindingSteps(identifier, declaratorId) {
  const steps = [];
  let current = identifier;
  while (current !== declaratorId) {
    const moved = stepUpBinding(current);
    if (!moved) return undefined;
    if (moved.step) steps.push(moved.step);
    current = moved.next;
  }
  return steps.reverse();
}

const isIdentifierNamed = (node, name) =>
  node.type === "Identifier" && node.name === name;
const isPromiseAllCallee = (callee) =>
  callee.type === "MemberExpression" &&
  !callee.computed &&
  isIdentifierNamed(callee.object, "Promise") &&
  isIdentifierNamed(callee.property, "all");
const isPromiseAllCall = (node) =>
  node.type === "CallExpression" &&
  isPromiseAllCallee(node.callee) &&
  node.arguments[0]?.type === "ArrayExpression";
const indexedElement = (value, index) =>
  value.type === "ArrayExpression"
    ? value.elements[index]
    : isPromiseAllCall(value)
      ? value.arguments[0].elements[index]
      : undefined;
const propertyValue = (value, key) =>
  value.type === "ObjectExpression"
    ? value.properties.find((item) => staticPropertyName(item) === key)?.value
    : undefined;

const isFunctionExpr = (expr) =>
  expr?.type === "FunctionExpression" ||
  expr?.type === "ArrowFunctionExpression";
const isVariableFuncDef = (def) =>
  def.type === "Variable" && def.node.id === def.name;
const asFunctionNode = (expr) => (isFunctionExpr(expr) ? expr : undefined);
function functionNodeFromDef(def) {
  if (def.type === "FunctionName") return def.node;
  return isVariableFuncDef(def)
    ? asFunctionNode(unwrapExpression(def.node.init))
    : undefined;
}
const returnedExpressions = (fnNode) =>
  fnNode.body.type === "BlockStatement"
    ? fnNode.body.body
        .filter((stmt) => stmt.type === "ReturnStatement")
        .map((stmt) => stmt.argument)
        .filter(Boolean)
    : [fnNode.body];

const isUnvisitedVarDef = (def, visited) =>
  def.type === "Variable" && Boolean(def.node.init) && !visited.has(def);
function varDefResolvesToKernel(def, steps, sourceCode, visited) {
  if (!isUnvisitedVarDef(def, visited)) return false;
  const defSteps = bindingSteps(def.name, def.node.id);
  if (!defSteps) return false;
  visited.add(def);
  return exprResolvesToKernel(
    def.node.init,
    [...defSteps, ...steps],
    sourceCode,
    visited,
  );
}
const defResolvesToKernel = (def, steps, sourceCode, visited) =>
  (steps.length === 0 && isKernelNamespaceImportDef(def)) ||
  varDefResolvesToKernel(def, steps, sourceCode, visited);
function identifierResolvesToKernel(id, steps, sourceCode, visited) {
  const variable = resolveVariable(sourceCode.getScope(id), id.name);
  return variable
    ? variable.defs.some((def) =>
        defResolvesToKernel(def, steps, sourceCode, visited),
      )
    : false;
}
function fnDefResolvesToKernel(def, steps, sourceCode, visited) {
  if (visited.has(def)) return false;
  const fnNode = functionNodeFromDef(def);
  if (!fnNode) return false;
  visited.add(def);
  return returnedExpressions(fnNode).some((ret) =>
    exprResolvesToKernel(ret, steps, sourceCode, visited),
  );
}
function callResolvesToKernel(call, steps, sourceCode, visited) {
  if (call.callee.type !== "Identifier") return false;
  const fnVar = resolveVariable(
    sourceCode.getScope(call.callee),
    call.callee.name,
  );
  return fnVar
    ? fnVar.defs.some((def) =>
        fnDefResolvesToKernel(def, steps, sourceCode, visited),
      )
    : false;
}

const isStaticMember = (node) =>
  node.type === "MemberExpression" &&
  !node.computed &&
  node.property.type === "Identifier";
function stepResolvesToKernel(value, steps, sourceCode, visited) {
  const [first, ...rest] = steps;
  const next =
    first.kind === "property"
      ? propertyValue(value, first.key)
      : indexedElement(value, first.index);
  return next ? exprResolvesToKernel(next, rest, sourceCode, visited) : false;
}
function memberOrCallResolvesToKernel(value, steps, sourceCode, visited) {
  if (isStaticMember(value))
    return exprResolvesToKernel(
      value.object,
      [{ kind: "property", key: value.property.name }, ...steps],
      sourceCode,
      visited,
    );
  return value.type === "CallExpression"
    ? callResolvesToKernel(value, steps, sourceCode, visited)
    : false;
}
function nonDirectResolvesToKernel(value, steps, sourceCode, visited) {
  if (value.type === "Identifier")
    return identifierResolvesToKernel(value, steps, sourceCode, visited);
  if (
    steps.length > 0 &&
    stepResolvesToKernel(value, steps, sourceCode, visited)
  )
    return true;
  return memberOrCallResolvesToKernel(value, steps, sourceCode, visited);
}
function exprResolvesToKernel(expr, steps, sourceCode, visited) {
  const value = unwrapExpression(expr);
  if (!value) return false;
  if (steps.length === 0 && isKernelImportExpression(value)) return true;
  return nonDirectResolvesToKernel(value, steps, sourceCode, visited);
}

const isKernelCommandStep = (step) =>
  step?.kind === "property" && kernelCommandCallees.has(step.key);
const destructuredKernelSteps = (def) =>
  def.type === "Variable" && def.node.init
    ? bindingSteps(def.name, def.node.id)
    : undefined;

function isKernelDestructuredDef(def, sourceCode) {
  const steps = destructuredKernelSteps(def);
  if (!steps || !isKernelCommandStep(steps.at(-1))) return false;
  return exprResolvesToKernel(
    def.node.init,
    steps.slice(0, -1),
    sourceCode,
    new Set([def]),
  );
}

function isKernelCommandIdentifier(callee, sourceCode) {
  const variable = resolveVariable(sourceCode.getScope(callee), callee.name);
  if (!variable) return false;
  return variable.defs.some(
    (def) =>
      isNamedKernelImportDef(def) || isKernelDestructuredDef(def, sourceCode),
  );
}

const isKernelCommandMember = (callee, sourceCode) =>
  isStaticMember(callee) &&
  kernelCommandCallees.has(callee.property.name) &&
  exprResolvesToKernel(callee.object, [], sourceCode, new Set());

export function kernelCalleeName(callee, sourceCode) {
  if (callee.type === "Identifier")
    return isKernelCommandIdentifier(callee, sourceCode)
      ? callee.name
      : undefined;
  return isKernelCommandMember(callee, sourceCode)
    ? callee.property.name
    : undefined;
}
