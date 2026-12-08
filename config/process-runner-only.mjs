import { withRuleDocs } from "./rule-docs.mjs";
import {
  bareParent,
  importedName,
  origin,
  scopeEntry,
} from "./template-rules.mjs";

const forbiddenLabels = new Map([
  ["bun:spawn", "Bun.spawn"],
  ["bun:spawnSync", "Bun.spawnSync"],
  ["bun:$", "Bun Shell ($)"],
  ["process:exit", "process.exit"],
]);
const directGlobalMethods = new Map([
  ["Bun", new Set(["spawn", "spawnSync"])],
  ["process", new Set(["exit"])],
]);
const directBunImports = new Set(["spawn", "spawnSync"]);

const forbiddenLabel = (resolved) =>
  resolved
    ? forbiddenLabels.get(`${resolved.module}:${resolved.name}`)
    : undefined;

const isPlainMember = (node) =>
  node?.type === "MemberExpression" &&
  !node.computed &&
  node.object.type === "Identifier";

const isDirectGlobalCall = (context, callee) => {
  if (!isPlainMember(callee)) return false;
  if (!directGlobalMethods.get(callee.object.name)?.has(callee.property.name))
    return false;
  return !scopeEntry(context, callee.object)?.defs.length;
};

const isBunImportDef = (def) =>
  def?.type === "ImportBinding" &&
  def.node.type === "ImportSpecifier" &&
  def.parent.source.value === "bun";

const isDirectBunImportCall = (context, callee) => {
  if (callee?.type !== "Identifier") return false;
  const def = scopeEntry(context, callee)?.defs[0];
  return isBunImportDef(def) && directBunImports.has(importedName(def.node));
};

const isDirectFallowCall = (context, callee) =>
  isDirectGlobalCall(context, callee) || isDirectBunImportCall(context, callee);

const isDirectCallSite = (context, node) =>
  node.parent?.type === "CallExpression" &&
  node.parent.callee === node &&
  isDirectFallowCall(context, node);

const isAliasedDeclaratorInit = (node) => {
  const outer = bareParent(node);
  return (
    outer.parent?.type === "VariableDeclarator" &&
    outer.parent.init === outer &&
    outer.parent.id.type === "Identifier"
  );
};

const isInTypeQuery = (node) => {
  for (let current = node.parent; current; current = current.parent) {
    if (current.type === "TSTypeQuery") return true;
    if (current.type !== "TSQualifiedName") return false;
  }
  return false;
};

const isValueRef = (ref) =>
  !ref.init && ref.isValueReference !== false && !isInTypeQuery(ref.identifier);

const isValueReference = (context, identifier) =>
  Boolean(
    scopeEntry(context, identifier)?.references.some(
      (ref) => ref.identifier === identifier && isValueRef(ref),
    ),
  );

const hasValueUse = (context, identifier) =>
  Boolean(scopeEntry(context, identifier)?.references.some(isValueRef));

const patternCollectors = new Map([
  [
    "Identifier",
    (pattern, list) => {
      list.push(pattern);
    },
  ],
  [
    "AssignmentPattern",
    (pattern, list) => {
      collectBoundIdentifiers(pattern.left, list);
    },
  ],
  [
    "ObjectPattern",
    (pattern, list) => {
      for (const property of pattern.properties)
        collectBoundIdentifiers(
          property.type === "RestElement" ? property.argument : property.value,
          list,
        );
    },
  ],
]);

function collectBoundIdentifiers(pattern, list = []) {
  patternCollectors.get(pattern?.type)?.(pattern, list);
  return list;
}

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
        const checkReference = (node) => {
          if (isDirectCallSite(context, node) || isAliasedDeclaratorInit(node))
            return;
          const what = forbiddenLabel(origin(context, node));
          if (what) report(node, what);
        };
        return {
          MemberExpression: checkReference,
          Identifier(node) {
            if (isValueReference(context, node)) checkReference(node);
          },
          VariableDeclarator(node) {
            for (const identifier of collectBoundIdentifiers(node.id)) {
              if (hasValueUse(context, identifier)) continue;
              const what = forbiddenLabel(origin(context, identifier));
              if (what) report(identifier, what);
            }
          },
        };
      },
    },
  }),
};
