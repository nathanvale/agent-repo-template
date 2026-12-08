import { withRuleDocs } from "./rule-docs.mjs";

const wrapperTypes = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
]);
const globalModules = {
  globalThis: { module: "global" },
  Bun: { module: "bun" },
  process: { module: "process" },
};
const forbiddenLabels = {
  "bun:spawn": "Bun.spawn",
  "bun:spawnSync": "Bun.spawnSync",
  "bun:$": "Bun Shell ($)",
  "process:exit": "process.exit",
};
const directGlobalMethods = {
  Bun: new Set(["spawn", "spawnSync"]),
  process: new Set(["exit"]),
};
const directBunImports = new Set(["spawn", "spawnSync"]);

const unwrap = (node) => {
  let current = node;
  while (current && wrapperTypes.has(current.type))
    current = current.expression;
  return current;
};

const unwrapParent = (node) => {
  let current = node;
  while (current.parent && wrapperTypes.has(current.parent.type))
    current = current.parent;
  return current;
};

const readStringLiteral = (node) =>
  typeof node.value === "string" ? node.value : undefined;

const readStaticTemplate = (node) =>
  node.expressions.length === 0 ? node.quasis[0].value.cooked : undefined;

const stringKey = (node) => {
  if (!node) return undefined;
  if (node.type === "Literal") return readStringLiteral(node);
  return node.type === "TemplateLiteral" ? readStaticTemplate(node) : undefined;
};

const memberName = (node) =>
  node.computed ? stringKey(node.property) : node.property.name;

const patternPropertyKey = (property) =>
  property.computed
    ? stringKey(property.key)
    : (stringKey(property.key) ?? property.key.name);

const findBinding = (context, identifier) => {
  let scope = context.sourceCode.getScope(identifier);
  while (scope && !scope.set.has(identifier.name)) scope = scope.upper;
  return scope?.set.get(identifier.name);
};

const normalizeModule = (source) => {
  const specifier = stringKey(source);
  return specifier === undefined
    ? undefined
    : { module: specifier.replace(/^node:/, "") };
};

const unboundModule = (name) =>
  globalModules[name] ?? { module: "global", name };

const stepKnownModule = (moduleName, name) =>
  moduleName === "global" ? unboundModule(name) : { module: moduleName, name };

const stepMember = (base, name) =>
  base?.module && base.name === undefined
    ? stepKnownModule(base.module, name)
    : { name };

const matchesPropertyValue = (value, node) =>
  value === node || value?.left === node;

const isOwnedProperty = (parent, node) =>
  parent?.type === "Property" && matchesPropertyValue(parent.value, node);

const isAssignedPattern = (parent, node) =>
  parent?.type === "AssignmentPattern" && parent.left === node;

const nextPatternParent = (node) => {
  const parent = node.parent;
  if (parent?.type === "ObjectPattern") return parent;
  return isAssignedPattern(parent, node) ? parent : undefined;
};

const stepPattern = (current, keys) => {
  if (!isOwnedProperty(current.parent, current))
    return { next: nextPatternParent(current), failed: false };
  const key = patternPropertyKey(current.parent);
  if (key === undefined) return { next: undefined, failed: true };
  keys.push(key);
  return { next: current.parent.parent, failed: false };
};

const walkPattern = (declarator, identifier, keys) => {
  let current = identifier;
  while (current && current !== declarator) {
    const step = stepPattern(current, keys);
    if (step.failed) return false;
    current = step.next;
  }
  return true;
};

const patternKeys = (declarator, identifier) => {
  const keys = [];
  if (!walkPattern(declarator, identifier, keys)) return undefined;
  return keys.length > 0 ? keys.reverse() : undefined;
};

const importedSymbolName = (specifier) =>
  specifier.type === "ImportSpecifier"
    ? (specifier.imported.name ?? specifier.imported.value)
    : undefined;

const resolveImportBinding = (def) => {
  const raw = def.parent.source.value;
  return {
    module: raw.replace(/^node:/, ""),
    name: importedSymbolName(def.node),
  };
};

const resolveVariableBinding = (def, node, context, depth) => {
  const { id, init } = def.node;
  if (id === def.name)
    return resolveExpression(context, init, depth) ?? { name: node.name };
  const keys = patternKeys(def.node, def.name);
  if (!keys) return { name: node.name };
  return keys.reduce(stepMember, resolveExpression(context, init, depth));
};

const bindingResolvers = {
  ImportBinding: (def) => resolveImportBinding(def),
  Variable: resolveVariableBinding,
};

const resolveIdentifier = (node, context, depth) => {
  const def = findBinding(context, node)?.defs[0];
  if (!def) return unboundModule(node.name);
  return (
    bindingResolvers[def.type]?.(def, node, context, depth) ?? {
      name: node.name,
    }
  );
};

const resolveMember = (node, context, depth) => {
  const name = memberName(node);
  return typeof name === "string"
    ? stepMember(resolveExpression(context, node.object, depth), name)
    : undefined;
};

const resolveRequire = (node) =>
  node.callee.type === "Identifier" && node.callee.name === "require"
    ? normalizeModule(node.arguments[0])
    : undefined;

const expressionResolvers = {
  Identifier: resolveIdentifier,
  MemberExpression: resolveMember,
  CallExpression: resolveRequire,
  ImportExpression: (node) => normalizeModule(node.source),
  AwaitExpression: (node, context, depth) =>
    resolveExpression(context, node.argument, depth),
  ChainExpression: (node, context, depth) =>
    resolveExpression(context, node.expression, depth),
  SequenceExpression: (node, context, depth) =>
    resolveExpression(context, node.expressions.at(-1), depth),
};

function resolveExpression(context, rawNode, depth = 0) {
  const node = unwrap(rawNode);
  if (!node || depth >= 8) return undefined;
  return expressionResolvers[node.type]?.(node, context, depth + 1);
}

const forbiddenLabel = (resolved) =>
  resolved ? forbiddenLabels[`${resolved.module}:${resolved.name}`] : undefined;

const isPlainMember = (node) =>
  node?.type === "MemberExpression" &&
  !node.computed &&
  node.object.type === "Identifier";

const isDirectGlobalCall = (context, callee) => {
  if (!isPlainMember(callee)) return false;
  if (!directGlobalMethods[callee.object.name]?.has(callee.property.name))
    return false;
  return !findBinding(context, callee.object)?.defs.length;
};

const isBunImportDef = (def) =>
  def?.type === "ImportBinding" &&
  def.node.type === "ImportSpecifier" &&
  def.parent.source.value === "bun";

const isDirectBunImportCall = (context, callee) => {
  if (callee?.type !== "Identifier") return false;
  const def = findBinding(context, callee)?.defs[0];
  return (
    isBunImportDef(def) && directBunImports.has(importedSymbolName(def.node))
  );
};

const isDirectFallowCall = (context, callee) =>
  isDirectGlobalCall(context, callee) || isDirectBunImportCall(context, callee);

const isCallTarget = (outer) =>
  outer.parent?.type === "CallExpression" && outer.parent.callee === outer;

const isTagTarget = (outer) =>
  outer.parent?.type === "TaggedTemplateExpression" &&
  outer.parent.tag === outer;

const isCallOrTag = (identifier) => {
  const outer = unwrapParent(identifier);
  return isCallTarget(outer) || isTagTarget(outer);
};

const patternCollectors = {
  Identifier: (pattern, list) => {
    list.push(pattern);
  },
  AssignmentPattern: (pattern, list) => {
    collectBoundIdentifiers(pattern.left, list);
  },
  ObjectPattern: (pattern, list) => {
    for (const property of pattern.properties)
      collectBoundIdentifiers(
        property.type === "RestElement" ? property.argument : property.value,
        list,
      );
  },
};

function collectBoundIdentifiers(pattern, list = []) {
  patternCollectors[pattern?.type]?.(pattern, list);
  return list;
}

const hasActiveCallUse = (context, identifier) =>
  Boolean(
    findBinding(context, identifier)?.references.some(
      (ref) => !ref.init && isCallOrTag(ref.identifier),
    ),
  );

export default {
  rules: withRuleDocs({
    "process-runner-only": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          bypass:
            "{{what}} bypasses the Process runner outside scripts/process-runner.ts. Repair: route process spawns through scripts/process-runner.ts, or set process.exitCode and return instead of calling process.exit.",
        },
      },
      create(context) {
        const report = (node, what) =>
          context.report({ node, messageId: "bypass", data: { what } });
        return {
          CallExpression(node) {
            const callee = unwrap(node.callee);
            if (isDirectFallowCall(context, callee)) return;
            const what = forbiddenLabel(resolveExpression(context, callee));
            if (what) report(callee, what);
          },
          TaggedTemplateExpression(node) {
            const tag = unwrap(node.tag);
            const what = forbiddenLabel(resolveExpression(context, tag));
            if (what) report(tag, what);
          },
          VariableDeclarator(node) {
            for (const identifier of collectBoundIdentifiers(node.id)) {
              if (hasActiveCallUse(context, identifier)) continue;
              const what = forbiddenLabel(
                resolveExpression(context, identifier),
              );
              if (what) report(identifier, what);
            }
          },
        };
      },
    },
  }),
};
