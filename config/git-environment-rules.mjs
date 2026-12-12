import { withRuleDocs } from "./rule-docs.mjs";
import { scopeEntry } from "./template-rules.mjs";

const defaultHelpers = [
  "gitEnvironment",
  "withoutRepositoryLocation",
  "stagedEnvironment",
];
const bunSpawns = new Set(["spawn", "spawnSync"]);
const runnerSpawns = new Set([
  "startChild",
  "startChildSession",
  "spawnBounded",
]);
const typeWrappers = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
]);
const repair =
  "Repair: pass env: gitEnvironment(process.env) or env: withoutRepositoryLocation(process.env) from scripts/git-environment.ts, so GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE and the hook variables from a calling git never reach this git.";

const isGitArgv = (node) =>
  node?.type === "ArrayExpression" &&
  node.elements[0]?.type === "Literal" &&
  node.elements[0].value === "git";

const memberName = (node) =>
  node.computed ? node.property.value : node.property.name;

const calleeName = (callee) => {
  if (callee.type === "Identifier") return callee.name;
  return callee.type === "MemberExpression" ? memberName(callee) : undefined;
};

const inheritedEnvironmentOwners = new Set(["process", "Bun"]);

const isProcessEnv = (node) =>
  node.type === "MemberExpression" &&
  node.object.type === "Identifier" &&
  inheritedEnvironmentOwners.has(node.object.name) &&
  memberName(node) === "env";

const isBunSpawn = (callee) =>
  callee.type === "MemberExpression" &&
  callee.object.type === "Identifier" &&
  callee.object.name === "Bun" &&
  bunSpawns.has(memberName(callee));

const isSpawn = (callee) =>
  isBunSpawn(callee) ||
  (callee.type === "Identifier" && runnerSpawns.has(callee.name));

const isObjectCall = (node, name) =>
  node?.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  node.callee.object.type === "Identifier" &&
  node.callee.object.name === "Object" &&
  memberName(node.callee) === name;

function keptEntries(node, next) {
  let entries = node;
  while (
    entries?.type === "CallExpression" &&
    entries.callee.type === "MemberExpression" &&
    memberName(entries.callee) === "filter"
  )
    entries = entries.callee.object;
  return (
    isObjectCall(entries, "entries") &&
    entries.arguments[0] !== undefined &&
    next(entries.arguments[0])
  );
}

const keyName = (property) =>
  property.computed ? property.key.value : property.key.name;

const environmentProperty = (options) =>
  options.properties.find(
    (property) => property.type === "Property" && keyName(property) === "env",
  );

const strippedBy = {
  CallExpression: (node, next, { helpers }) =>
    helpers.has(calleeName(node.callee)) ||
    (isObjectCall(node, "fromEntries") && keptEntries(node.arguments[0], next)),
  ObjectExpression: (node, next) =>
    node.properties.every(
      (property) =>
        property.type !== "SpreadElement" || next(property.argument),
    ),
  LogicalExpression: (node, next) => next(node.left) && next(node.right),
  ConditionalExpression: (node, next) =>
    next(node.consequent) && next(node.alternate),
  Identifier: (node, next, { context }) => {
    const def = scopeEntry(context, node)?.defs[0];
    const init =
      def?.type === "Variable" && def.node.id === def.name
        ? def.node.init
        : undefined;
    return init ? next(init) : true;
  },
};

function judge(context, helpers, node, depth) {
  if (depth > 8) return true;
  const next = (inner) => judge(context, helpers, inner, depth + 1);
  if (typeWrappers.has(node.type)) return next(node.expression);
  if (isProcessEnv(node)) return false;
  const rule = strippedBy[node.type];
  return rule === undefined ? true : rule(node, next, { context, helpers });
}

export default {
  rules: withRuleDocs({
    "git-spawn-environment": {
      meta: {
        type: "problem",
        schema: [
          {
            type: "object",
            properties: {
              helpers: { type: "array", items: { type: "string" } },
            },
            additionalProperties: false,
          },
        ],
        messages: {
          inherited: `This git spawn passes no env, so it inherits the caller's GIT_DIR and the other repository location variables. ${repair}`,
          unstripped: `This git spawn's env does not come from the stripped environment helper, so it can carry the caller's GIT_DIR and the other repository location variables. ${repair}`,
        },
      },
      create(context) {
        const helpers = new Set([
          ...defaultHelpers,
          ...(context.options[0]?.helpers ?? []),
        ]);
        return {
          CallExpression(node) {
            const [argv, options] = node.arguments;
            if (!isSpawn(node.callee) || !isGitArgv(argv)) return;
            const bare = isBunSpawn(node.callee);
            if (options === undefined) {
              if (bare) context.report({ node, messageId: "inherited" });
              return;
            }
            if (options.type !== "ObjectExpression") return;
            const env = environmentProperty(options);
            if (env === undefined) {
              if (bare) context.report({ node, messageId: "inherited" });
            } else if (!judge(context, helpers, env.value, 0))
              context.report({ node: env, messageId: "unstripped" });
          },
        };
      },
    },
  }),
};
