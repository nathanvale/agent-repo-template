import { withRuleDocs } from "./rule-docs.mjs";
import {
  knownString,
  origin,
  propertyName,
  scopeEntry,
} from "./value-origin.mjs";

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

const memberName = (node, context) => propertyName(node, context);

const calleeName = (callee, context) => {
  const name = origin(context, callee)?.name;
  if (name !== undefined) return name;
  if (callee.type === "Identifier") return callee.name;
  return callee.type === "MemberExpression"
    ? memberName(callee, context)
    : undefined;
};

const isProcessEnv = (node, context) => {
  const resolved = origin(context, node);
  return (
    (resolved?.module === "process" || resolved?.module === "bun") &&
    resolved.name === "env"
  );
};

const isBunSpawn = (callee, context) => {
  const resolved = origin(context, callee);
  return resolved?.module === "bun" && bunSpawns.has(resolved.name);
};

const isSpawn = (callee, context) =>
  isBunSpawn(callee, context) || runnerSpawns.has(calleeName(callee, context));

const isObjectCall = (node, name, context) =>
  node?.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  node.callee.object.type === "Identifier" &&
  node.callee.object.name === "Object" &&
  memberName(node.callee, context) === name;

function keptEntries(node, next, context) {
  let entries = node;
  while (
    entries?.type === "CallExpression" &&
    entries.callee.type === "MemberExpression" &&
    memberName(entries.callee, context) === "filter"
  )
    entries = entries.callee.object;
  return (
    isObjectCall(entries, "entries", context) &&
    entries.arguments[0] !== undefined &&
    next(entries.arguments[0])
  );
}

const readsInheritedGitVariable = (node, context) =>
  node.type === "MemberExpression" &&
  isProcessEnv(node.object, context) &&
  String(memberName(node, context)).startsWith("GIT_");

const keyName = (property, context) => {
  if (property.computed) return knownString(context, property.key);
  if (property.key.type === "Identifier") return property.key.name;
  if (property.key.type === "Literal" && typeof property.key.value === "string")
    return property.key.value;
  return undefined;
};

const environmentProperty = (options, context) =>
  options.properties.find(
    (property) =>
      property.type === "Property" && keyName(property, context) === "env",
  );

function callBindings(fn, args, caller) {
  const bindings = { fn, caller, values: new Map() };
  fn.params.forEach((param, index) => {
    const arg = args[index];
    const name = param.type === "AssignmentPattern" ? param.left : param;
    if (name.type !== "Identifier") return;
    bindings.values.set(
      name,
      arg === undefined
        ? { value: param.right, bindings }
        : { value: arg, bindings: caller, fallback: param.right },
    );
  });
  return bindings;
}

const isOptionalParameter = (context, node) =>
  node.type === "Identifier" &&
  scopeEntry(context, node)?.defs[0]?.name.optional === true;

const mayTakeFallback = (bound, context) =>
  bound.fallback !== undefined &&
  bound.bindings === null &&
  isOptionalParameter(context, bound.value);

function judgeUnbound(def, next) {
  const written = defaultValue(def);
  return written === undefined || next(written, null);
}

function judgeBound(bound, next, { context, bindings }) {
  if (bound?.value === undefined) return false;
  const steps = bound.bindings === bindings ? 1 : 0;
  return (
    next(bound.value, bound.bindings, steps) &&
    (!mayTakeFallback(bound, context) || next(bound.fallback, bindings))
  );
}

function judgeParameter(def, next, { context, bindings }) {
  let owner = bindings;
  while (owner !== null && owner.fn !== def.node) owner = owner.caller;
  return owner === null
    ? judgeUnbound(def, next)
    : judgeBound(owner.values.get(def.name), next, {
        context,
        bindings: owner,
      });
}

const strippedBy = {
  CallExpression: (node, next, { context, helpers, bindings }) => {
    if (
      helpers.has(calleeName(node.callee, context)) ||
      (isObjectCall(node, "fromEntries", context) &&
        keptEntries(node.arguments[0], next, context))
    )
      return true;
    const fn = localFunction(context, node.callee);
    if (fn === undefined) return false;
    const returned = returnedValues(context, fn);
    const calleeBindings = callBindings(fn, node.arguments, bindings);
    return (
      returned.length > 0 &&
      returned.every(
        (value) => value !== undefined && next(value, calleeBindings),
      )
    );
  },
  ObjectExpression: (node, next, { context }) =>
    node.properties.every((property) =>
      property.type === "SpreadElement"
        ? next(property.argument)
        : !readsInheritedGitVariable(property.value, context),
    ),
  LogicalExpression: (node, next) => next(node.left) && next(node.right),
  ConditionalExpression: (node, next) =>
    next(node.consequent) && next(node.alternate),
  Identifier: (node, next, { context, bindings }) => {
    const def = scopeEntry(context, node)?.defs[0];
    if (def === undefined) return node.name !== "undefined";
    if (def.type === "Variable" && def.node.id === def.name)
      return def.node.init ? next(def.node.init) : false;
    return def.type === "Parameter"
      ? judgeParameter(def, next, { context, bindings })
      : true;
  },
};

function spawnOptions(context, node) {
  if (node?.type !== "Identifier") return node;
  const def = scopeEntry(context, node)?.defs[0];
  const init =
    def?.type === "Variable" && def.node.id === def.name
      ? def.node.init
      : undefined;
  return init?.type === "ObjectExpression" ? init : node;
}

function judge(context, helpers, node, depth, bindings = null) {
  if (depth > 8) return true;
  const next = (inner, nextBindings = bindings, steps = 1) =>
    judge(context, helpers, inner, depth + steps, nextBindings);
  if (typeWrappers.has(node.type)) return next(node.expression);
  if (isProcessEnv(node, context)) return false;
  const rule = strippedBy[node.type];
  return rule === undefined
    ? true
    : rule(node, next, { context, helpers, bindings });
}

const hardenedHelpers = new Set(["gitEnvironment", "stagedEnvironment"]);
const hardeningSets = new Set(["gitHardening"]);
const safetyValues = new Map([
  ["GIT_OPTIONAL_LOCKS", "0"],
  ["GIT_NO_LAZY_FETCH", "1"],
]);
const safetyKeys = [...safetyValues.keys()];
const functionTypes = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);
const boundBy = new Map([
  ["spawn", "timeout"],
  ["spawnSync", "timeout"],
  ["startChild", "limitMilliseconds"],
  ["startChildSession", "limitMilliseconds"],
]);
const boundedByDefault = new Set(["spawnBounded"]);
const safetyRepair =
  "Repair: pass env: gitEnvironment(process.env) from scripts/git-environment.ts (or spread gitHardening, or write GIT_OPTIONAL_LOCKS and GIT_NO_LAZY_FETCH) and a bound (timeout for Bun.spawn and Bun.spawnSync, limitMilliseconds for startChild and startChildSession, the fourth argument of runProcess), in an options object literal at the call.";

const isRunProcess = (callee, context) =>
  calleeName(callee, context) === "runProcess";

const shared = (left, right) =>
  new Set([...left].filter((key) => right.has(key)));

function sharedByAll(sets) {
  let found;
  for (const set of sets)
    found = found === undefined ? set : shared(found, set);
  return found ?? new Set();
}

function returnedValues(context, fn) {
  if (fn.body.type !== "BlockStatement") return [fn.body];
  const found = [];
  const visit = (node) => {
    if (node.type === "ReturnStatement") found.push(node.argument ?? undefined);
    else if (!functionTypes.has(node.type))
      for (const key of context.sourceCode.visitorKeys[node.type] ?? [])
        for (const child of [node[key]].flat())
          if (typeof child?.type === "string") visit(child);
  };
  visit(fn.body);
  return found;
}

const variableValue = (def) =>
  def?.type === "Variable" && def.node.id === def.name
    ? (def.node.init ?? undefined)
    : undefined;

function defaultValue(def) {
  const pattern = def?.name.parent;
  return def?.type === "Parameter" &&
    pattern?.type === "AssignmentPattern" &&
    pattern.left === def.name
    ? pattern.right
    : undefined;
}

const writtenDefinition = (defs) =>
  defs.find(({ node }) => node.body) ?? defs[0];

function localFunction(context, callee) {
  if (callee.type !== "Identifier") return undefined;
  const def = writtenDefinition(scopeEntry(context, callee)?.defs ?? []);
  const written = def?.type === "FunctionName" ? def.node : variableValue(def);
  return functionTypes.has(written?.type) ? written : undefined;
}

const carriedBy = {
  CallExpression: (node, next, { context }) => {
    if (hardenedHelpers.has(calleeName(node.callee, context)))
      return new Set(safetyKeys);
    if (isObjectCall(node, "fromEntries", context)) {
      const entries = node.arguments[0];
      return isObjectCall(entries, "entries", context) &&
        entries.arguments[0] !== undefined
        ? next(entries.arguments[0])
        : new Set();
    }
    const fn = localFunction(context, node.callee);
    return fn === undefined
      ? new Set()
      : sharedByAll(returnedValues(context, fn).map(next));
  },
  ObjectExpression: (node, next, { context }) => {
    const found = new Set();
    for (const property of node.properties)
      if (property.type === "SpreadElement")
        for (const key of next(property.argument)) found.add(key);
      else {
        const name = keyName(property, context);
        const expected = safetyValues.get(name);
        if (expected === undefined) continue;
        if (knownString(context, property.value) === expected) found.add(name);
        else found.delete(name);
      }
    return found;
  },
  LogicalExpression: (node, next) => shared(next(node.left), next(node.right)),
  ConditionalExpression: (node, next) =>
    shared(next(node.consequent), next(node.alternate)),
  Identifier: (node, next, { context }) => {
    if (hardeningSets.has(node.name)) return new Set(safetyKeys);
    const def = scopeEntry(context, node)?.defs[0];
    return next(variableValue(def) ?? defaultValue(def));
  },
};

function carried(context, node, depth) {
  if (depth > 8 || node === undefined) return new Set();
  const next = (inner) => carried(context, inner, depth + 1);
  if (typeWrappers.has(node.type)) return next(node.expression);
  const rule = carriedBy[node.type];
  return rule === undefined ? new Set() : rule(node, next, { context });
}

const isUndefined = (node) =>
  node === undefined ||
  (node.type === "Identifier" && node.name === "undefined");

function readableOptions(context, written) {
  if (written === undefined)
    return { type: "ObjectExpression", properties: [] };
  const options = spawnOptions(context, written);
  return options.type === "ObjectExpression" &&
    options.properties.every((property) => property.type === "Property")
    ? options
    : undefined;
}

function optionParts(context, name, options) {
  if (options === undefined) return { kind: "opaque" };
  const bound = options.properties.find(
    (property) => keyName(property, context) === boundBy.get(name),
  );
  return {
    kind: "read",
    env: environmentProperty(options, context)?.value,
    bounded:
      boundedByDefault.has(name) ||
      (bound !== undefined && !isUndefined(bound.value)),
  };
}

function gitSpawnParts(context, node) {
  const [argv, written, env, limit] = node.arguments;
  if (!isGitArgv(argv)) return undefined;
  if (isRunProcess(node.callee, context))
    return { kind: "read", env, bounded: !isUndefined(limit) };
  return isSpawn(node.callee, context)
    ? optionParts(
        context,
        calleeName(node.callee, context),
        readableOptions(context, written),
      )
    : undefined;
}

function checkRunProcessEnv(context, helpers, runEnv) {
  if (runEnv !== undefined && !judge(context, helpers, runEnv, 0))
    context.report({ node: runEnv, messageId: "unstripped" });
}

function checkSpawnEnv(context, helpers, node, options, bare) {
  const env = environmentProperty(options, context);
  if (env === undefined) {
    if (bare) context.report({ node, messageId: "inherited" });
    return;
  }
  if (!judge(context, helpers, env.value, 0))
    context.report({ node: env, messageId: "unstripped" });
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
            const [argv, written, runEnv] = node.arguments;
            if (!isGitArgv(argv)) return;
            if (isRunProcess(node.callee, context)) {
              checkRunProcessEnv(context, helpers, runEnv);
              return;
            }
            const options = spawnOptions(context, written);
            if (!isSpawn(node.callee, context)) return;
            const bare = isBunSpawn(node.callee, context);
            if (options === undefined) {
              if (bare) context.report({ node, messageId: "inherited" });
              return;
            }
            if (options.type !== "ObjectExpression") return;
            checkSpawnEnv(context, helpers, node, options, bare);
          },
        };
      },
    },
    "git-spawn-safety": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          opaque: `This git spawn's options are not an object literal this rule can read, so its environment and bound cannot be checked. ${safetyRepair}`,
          unhardened: `This git spawn's env does not provably set {{missing}}, so git can take optional locks or fetch missing objects lazily. ${safetyRepair}`,
          unbounded: `This git spawn has no bound, so a hung git hangs its caller. ${safetyRepair}`,
        },
      },
      create(context) {
        return {
          CallExpression(node) {
            const parts = gitSpawnParts(context, node);
            if (parts === undefined) return;
            if (parts.kind === "opaque") {
              context.report({ node, messageId: "opaque" });
              return;
            }
            const found = carried(context, parts.env, 0);
            const missing = safetyKeys.filter((key) => !found.has(key));
            if (missing.length > 0)
              context.report({
                node: parts.env ?? node,
                messageId: "unhardened",
                data: { missing: missing.join(" and ") },
              });
            if (!parts.bounded)
              context.report({ node, messageId: "unbounded" });
          },
        };
      },
    },
  }),
};
