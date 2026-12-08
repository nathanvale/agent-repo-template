import { withRuleDocs } from "./rule-docs.mjs";
import {
  bare,
  bareParent,
  importedName,
  origin,
  scopeEntry,
} from "./template-rule-origin.mjs";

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

const isCallTarget = (outer) =>
  outer.parent?.type === "CallExpression" && outer.parent.callee === outer;

const isTagTarget = (outer) =>
  outer.parent?.type === "TaggedTemplateExpression" &&
  outer.parent.tag === outer;

const isCallOrTag = (identifier) => {
  const outer = bareParent(identifier);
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
    scopeEntry(context, identifier)?.references.some(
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
            const callee = bare(node.callee);
            if (isDirectFallowCall(context, callee)) return;
            const what = forbiddenLabel(origin(context, callee));
            if (what) report(callee, what);
          },
          TaggedTemplateExpression(node) {
            const tag = bare(node.tag);
            const what = forbiddenLabel(origin(context, tag));
            if (what) report(tag, what);
          },
          VariableDeclarator(node) {
            for (const identifier of collectBoundIdentifiers(node.id)) {
              if (hasActiveCallUse(context, identifier)) continue;
              const what = forbiddenLabel(origin(context, identifier));
              if (what) report(identifier, what);
            }
          },
        };
      },
    },
  }),
};
