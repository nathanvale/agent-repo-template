import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { ruleDocsUrl, withRuleDocs } from "./rule-docs.mjs";

const refusalFilesKey = "refusalFiles";

const refusalFilesByRoot = new Map();

const refusalFilesDocs = ruleDocsUrl("repair-through-refusal-line");

const isFile = (path) => existsSync(path) && statSync(path).isFile();

function readRefusalFiles(root) {
  const manifest = join(root, "package.json");
  if (!existsSync(manifest)) return [];
  const listed = JSON.parse(readFileSync(manifest, "utf8"))?.[refusalFilesKey];
  if (listed === undefined) return [];
  if (
    !Array.isArray(listed) ||
    !listed.every((path) => typeof path === "string")
  )
    throw new Error(
      `${manifest} "${refusalFilesKey}" must be a list of paths from the folder that holds it. Repair: set it to a list such as ["src/shared/refusal-line.ts"], or remove it. (${refusalFilesDocs})`,
    );
  const missing = listed.filter((path) => !isFile(join(root, path)));
  if (missing.length > 0)
    throw new Error(
      `${manifest} "${refusalFilesKey}" names ${missing.map((path) => JSON.stringify(path)).join(", ")}, which is not a file. A missing refusal file is never read as allowed. Repair: create the file, or remove it from "${refusalFilesKey}". (${refusalFilesDocs})`,
    );
  return listed.map((path) => posix.normalize(path.replaceAll("\\", "/")));
}

const refusalFilesOf = (root) => {
  if (!refusalFilesByRoot.has(root))
    refusalFilesByRoot.set(root, readRefusalFiles(root));
  return refusalFilesByRoot.get(root);
};

const manifestRootOf = (path) => {
  let folder = dirname(path);
  while (!existsSync(join(folder, "package.json"))) {
    const parent = dirname(folder);
    if (parent === folder) return undefined;
    folder = parent;
  }
  return folder;
};

const isRefusalFile = (filename) => {
  const root = manifestRootOf(resolve(filename));
  if (root === undefined) return false;
  const path = relative(root, resolve(filename)).replaceAll("\\", "/");
  return refusalFilesOf(root).some(
    (listed) => listed === path || listed === `${path}.ts`,
  );
};

const refusalSourceOf = (source, filename) =>
  typeof source === "string" &&
  source.startsWith(".") &&
  isRefusalFile(resolve(dirname(filename), source))
    ? "refusal-entry.ts"
    : source;

const withRefusalFileSources = (imports, filename) =>
  new Map(
    [...imports].map(([local, binding]) => [
      local,
      { ...binding, source: refusalSourceOf(binding.source, filename) },
    ]),
  );

const importedSinks = [
  { name: "runEntry", from: /(?:^|\/)refusal-entry(?:\.ts)?$/ },
  { name: "runProcess", from: /^agent-cli-kernel$/ },
];

const frontDoorSink = { name: "runFrontDoor", file: /(?:^|\/)src\/cli\.ts$/ };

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

const innerCallee = (call) => {
  let callee = call.callee;
  while (callee.type === "CallExpression") callee = callee.callee;
  return callee;
};

const isImportedSink = (binding, name) =>
  binding !== undefined &&
  importedSinks.some(
    (sink) => sink.name === name && sink.from.test(binding.source),
  );

const dynamicImportSource = (node) => {
  const expression = node.type === "AwaitExpression" ? node.argument : node;
  return expression.type === "ImportExpression" &&
    expression.source.type === "Literal" &&
    typeof expression.source.value === "string"
    ? expression.source.value
    : undefined;
};

const memberObjectSource = (object, imports, filename) => {
  const dynamic = dynamicImportSource(object);
  if (dynamic !== undefined) return refusalSourceOf(dynamic, filename);
  if (object.type !== "Identifier") return undefined;
  const binding = imports.get(object.name);
  return binding?.imported === "*" ? binding.source : undefined;
};

const memberSink = (callee, imports, filename) => {
  if (callee.computed) return false;
  const source = memberObjectSource(callee.object, imports, filename);
  return (
    source !== undefined && isImportedSink({ source }, callee.property.name)
  );
};

const sinkOf = (callee, imports, filename) => {
  if (callee.type === "Identifier") {
    const binding = imports.get(callee.name);
    return isImportedSink(binding, binding?.imported);
  }
  return (
    callee.type === "MemberExpression" && memberSink(callee, imports, filename)
  );
};

const isFrontDoor = (callee, frontDoorDeclared) =>
  frontDoorDeclared &&
  callee.type === "Identifier" &&
  callee.name === frontDoorSink.name;

const onlyStatement = (statement) =>
  statement.type === "BlockStatement"
    ? statement.body.length === 1
      ? statement.body[0]
      : undefined
    : statement;

const awaited = (expression) =>
  expression.type === "AwaitExpression" ? expression.argument : expression;

const endsInRefusalEntry = (node, imports, frontDoorDeclared, filename) => {
  if (node.alternate !== null) return false;
  const statement = onlyStatement(node.consequent);
  if (statement?.type !== "ExpressionStatement") return false;
  const expression = awaited(statement.expression);
  if (expression.type !== "CallExpression") return false;
  const callee = innerCallee(expression);
  return (
    sinkOf(callee, imports, filename) || isFrontDoor(callee, frontDoorDeclared)
  );
};

const importedName = (specifier) => {
  if (specifier.type === "ImportNamespaceSpecifier") return "*";
  if (specifier.type === "ImportDefaultSpecifier") return "default";
  return specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value;
};

const importsOf = (program) =>
  new Map(
    program.body
      .filter((statement) => statement.type === "ImportDeclaration")
      .flatMap((declaration) =>
        declaration.specifiers.map((specifier) => [
          specifier.local.name,
          {
            imported: importedName(specifier),
            source: declaration.source.value,
          },
        ]),
      ),
  );

const declaresFrontDoor = (program, filename) =>
  frontDoorSink.file.test(filename.replaceAll("\\", "/")) &&
  program.body.some((statement) => {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? statement.declaration
        : statement;
    return (
      declaration?.type === "FunctionDeclaration" &&
      declaration.id?.name === frontDoorSink.name
    );
  });

const workspacePackageSource = /(?:^|\/)(packages\/[^/]+\/src)\//;

const sinkFor = (filename) => {
  const folder = workspacePackageSource.exec(
    filename.replaceAll("\\", "/"),
  )?.[1];
  return folder === undefined
    ? "scripts/refusal-entry.ts"
    : `${folder}/refusal-entry.ts (copy scripts/refusal-entry.ts there if the package has none)`;
};

const entryNamesRepair = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      raw: "This entry point lets a thrown error leave with no Repair: its import.meta.main block is not one call to runEntry imported from a refusal-entry.ts or a file listed under refusalFiles in package.json, to runProcess imported from agent-cli-kernel, or to the runFrontDoor that src/cli.ts declares. Repair: make the block one call, await runEntry({ check, repair }, main), with runEntry imported from {{sink}}, so every thrown error prints its cause and a Repair.",
    },
  },
  create(context) {
    let imports = new Map();
    let frontDoorDeclared = false;
    return {
      Program(program) {
        imports = withRefusalFileSources(importsOf(program), context.filename);
        frontDoorDeclared = declaresFrontDoor(program, context.filename);
      },
      IfStatement(node) {
        if (
          isImportMetaMain(node.test) &&
          !endsInRefusalEntry(
            node,
            imports,
            frontDoorDeclared,
            context.filename,
          )
        )
          context.report({
            node: node.test,
            messageId: "raw",
            data: { sink: sinkFor(context.filename) },
          });
      },
    };
  },
};

const refusalEntryFile = /(?:^|\/)refusal-entry\.ts$/;

const repairThroughRefusalLine = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      raw: "Hand-written Repair: strings bypass refusalLine and drop the docs link. Repair: build the refusal with refusalLine({ cause, repair, docs }) from scripts/refusal-entry.ts.",
    },
  },
  create(context) {
    if (
      refusalEntryFile.test(context.filename.replaceAll("\\", "/")) ||
      isRefusalFile(context.filename)
    )
      return {};
    return {
      Literal(node) {
        if (typeof node.value === "string" && node.value.includes("Repair:"))
          context.report({ node, messageId: "raw" });
      },
      TemplateLiteral(node) {
        if (
          node.quasis.some((quasi) =>
            (quasi.value.cooked ?? quasi.value.raw).includes("Repair:"),
          )
        )
          context.report({ node, messageId: "raw" });
      },
    };
  },
};

export default {
  rules: withRuleDocs({
    "entry-names-repair": entryNamesRepair,
    "repair-through-refusal-line": repairThroughRefusalLine,
  }),
};
