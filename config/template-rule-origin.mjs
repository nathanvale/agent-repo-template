const typeWrappers = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
]);

export const bare = (node) =>
  typeWrappers.has(node?.type) ? bare(node.expression) : node;

export const bareParent = (node) => {
  let current = node;
  while (current.parent && typeWrappers.has(current.parent.type))
    current = current.parent;
  return current;
};

const globalModules = {
  globalThis: { module: "global" },
  Bun: { module: "bun" },
  process: { module: "process" },
};

const staticString = (node) => {
  if (!node) return undefined;
  if (node.type === "Literal")
    return typeof node.value === "string" ? node.value : undefined;
  return node.type === "TemplateLiteral" && node.expressions.length === 0
    ? node.quasis[0].value.cooked
    : undefined;
};

export const propertyName = (node) =>
  node.computed ? staticString(node.property) : node.property.name;

const patternPropertyName = (property) =>
  property.computed
    ? staticString(property.key)
    : (staticString(property.key) ?? property.key.name);

const lookup = (context, node) => {
  for (
    let scope = context.sourceCode.getScope(node);
    scope;
    scope = scope.upper
  )
    if (scope.set.has(node.name)) return scope.set.get(node.name);
};

export const scopeEntry = lookup;

const moduleObject = (source) => {
  const specifier = staticString(source);
  return specifier === undefined
    ? undefined
    : { module: specifier.replace(/^node:/, "") };
};

const unboundGlobal = (name) =>
  globalModules[name] ?? { module: "global", name };

const memberOf = (base, name) => {
  if (!base?.module || base.name !== undefined) return { name };
  return base.module === "global"
    ? unboundGlobal(name)
    : { module: base.module, name };
};

const isOwnedProperty = (parent, node) =>
  parent?.type === "Property" &&
  (parent.value === node || parent.value?.left === node);

const nextPatternParent = (node) => {
  const parent = node.parent;
  if (parent?.type === "ObjectPattern") return parent;
  return parent?.type === "AssignmentPattern" && parent.left === node
    ? parent
    : undefined;
};

const stepPattern = (current, keys) => {
  if (!isOwnedProperty(current.parent, current))
    return { next: nextPatternParent(current), failed: false };
  const key = patternPropertyName(current.parent);
  if (key === undefined) return { next: undefined, failed: true };
  keys.push(key);
  return { next: current.parent.parent, failed: false };
};

const patternKeys = (declarator, identifier) => {
  const keys = [];
  let current = identifier;
  while (current && current !== declarator) {
    const step = stepPattern(current, keys);
    if (step.failed) return undefined;
    current = step.next;
  }
  return keys.length > 0 ? keys.reverse() : undefined;
};

export const importedName = (specifier) =>
  specifier.type === "ImportSpecifier"
    ? (specifier.imported.name ?? specifier.imported.value)
    : undefined;

const definitionTracers = {
  ImportBinding: (def) => ({
    module: def.parent.source.value.replace(/^node:/, ""),
    name: importedName(def.node),
  }),
  Variable: (def, node, next) => {
    const { id, init } = def.node;
    if (id === def.name) return next(init) ?? { name: node.name };
    const keys = patternKeys(def.node, def.name);
    if (!keys) return { name: node.name };
    return keys.reduce(memberOf, next(init));
  },
};

const traceIdentifier = (node, next, context) => {
  const def = lookup(context, node)?.defs[0];
  if (!def) return unboundGlobal(node.name);
  return definitionTracers[def.type]?.(def, node, next) ?? { name: node.name };
};

const tracers = {
  Identifier: traceIdentifier,
  MemberExpression: (node, next) => {
    const name = propertyName(node);
    return typeof name === "string"
      ? memberOf(next(node.object), name)
      : undefined;
  },
  CallExpression: (node) =>
    node.callee.type === "Identifier" && node.callee.name === "require"
      ? moduleObject(node.arguments[0])
      : undefined,
  ImportExpression: (node) => moduleObject(node.source),
  AwaitExpression: (node, next) => next(node.argument),
  ChainExpression: (node, next) => next(node.expression),
  SequenceExpression: (node, next) => next(node.expressions.at(-1)),
};

export const origin = (context, node, depth = 0) => {
  const inner = bare(node);
  return inner && depth < 8
    ? tracers[inner.type]?.(
        inner,
        (next) => origin(context, next, depth + 1),
        context,
      )
    : undefined;
};
