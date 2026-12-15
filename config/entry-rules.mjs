import { withRuleDocs } from "./rule-docs.mjs";

const refusalEntries = new Set(["runEntry", "runFrontDoor", "runProcess"]);

export const signalEntries = [
  {
    path: "scripts/skip-branch-gates.ts",
    reason:
      "Its exit 1 is a signal that tells bun run check to run the branch gates, not a refusal, so it prints nothing on that path.",
  },
];

const isImportMetaMain = (node) =>
  node?.type === "MemberExpression" &&
  node.object.type === "MetaProperty" &&
  node.object.meta.name === "import" &&
  node.property.type === "Identifier" &&
  node.property.name === "main";

const calleeName = (call) => {
  let callee = call.callee;
  while (callee.type === "CallExpression") callee = callee.callee;
  if (callee.type === "Identifier") return callee.name;
  if (callee.type === "MemberExpression" && !callee.computed)
    return callee.property.name;
  return undefined;
};

const onlyStatement = (statement) =>
  statement.type === "BlockStatement"
    ? statement.body.length === 1
      ? statement.body[0]
      : undefined
    : statement;

const awaited = (expression) =>
  expression.type === "AwaitExpression" ? expression.argument : expression;

const endsInRefusalEntry = (node) => {
  if (node.alternate !== null) return false;
  const statement = onlyStatement(node.consequent);
  if (statement?.type !== "ExpressionStatement") return false;
  const expression = awaited(statement.expression);
  return (
    expression.type === "CallExpression" &&
    refusalEntries.has(calleeName(expression))
  );
};

const entryNamesRepair = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      raw: "This entry point lets a thrown error leave with no Repair: its import.meta.main block is not one call to runEntry, runFrontDoor or runProcess. Repair: make the block one call, await runEntry({ check, repair }, main), with runEntry from scripts/refusal-entry.ts, so every thrown error prints its cause and a Repair.",
    },
  },
  create(context) {
    return {
      IfStatement(node) {
        if (isImportMetaMain(node.test) && !endsInRefusalEntry(node))
          context.report({ node: node.test, messageId: "raw" });
      },
    };
  },
};

export default {
  rules: withRuleDocs({ "entry-names-repair": entryNamesRepair }),
};
