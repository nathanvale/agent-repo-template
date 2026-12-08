import { dirname, relative, resolve } from "node:path";
import { withRuleDocs } from "./rule-docs.mjs";

const kernelCommandCallees = new Set(["command", "changing"]);
const defaultCommandRegistryFiles = ["src/commands.ts"];
const stringArraySchema = { type: "array", items: { type: "string" } };

const specifierReaders = {
  Literal: (node) => (typeof node.value === "string" ? node.value : undefined),
  TemplateLiteral: (node) =>
    node.expressions.length === 0 ? node.quasis[0].value.cooked : undefined,
};
const staticModuleSpecifier = (node) =>
  node ? specifierReaders[node.type]?.(node) : undefined;

function srcRelativeSegments(srcRoot, filePath) {
  const rel = relative(srcRoot, filePath).replaceAll("\\", "/");
  return !rel || rel.startsWith("..") || rel.startsWith("/")
    ? undefined
    : { rel, segments: rel.split("/") };
}

function resolveSrcTarget(specifier, absFile, srcRoot) {
  if (!specifier.startsWith(".")) return undefined;
  const target = srcRelativeSegments(
    srcRoot,
    resolve(dirname(absFile), specifier),
  );
  return target && target.segments.length >= 2 ? target : undefined;
}

const isKernelSpecifier = (specifier) =>
  specifier === "agent-cli-kernel" || specifier.startsWith("agent-cli-kernel/");

const isOwnInterfaceTarget = (segments, subject) =>
  segments.length === 2 &&
  segments[0] === subject &&
  segments[1] === `${subject}.ts`;

function allowedSubjectCommandImport(specifier, state) {
  if (isKernelSpecifier(specifier)) return true;
  const target = resolveSrcTarget(specifier, state.absFile, state.srcRoot);
  if (!target) return false;
  return (
    state.sharedSet.has(target.segments[0]) ||
    isOwnInterfaceTarget(target.segments, state.importerSubject)
  );
}

function isPublicSubjectFile(target, subject, shippedSet) {
  const within = target.segments.slice(1).join("/");
  return (
    within === `${subject}.ts` ||
    within === "command.ts" ||
    shippedSet.has(`src/${target.rel}`)
  );
}

const isExemptSubject = (subject, state) =>
  state.sharedSet.has(subject) || state.importerSubject === subject;

function reachThroughTarget(specifier, state) {
  const target = resolveSrcTarget(specifier, state.absFile, state.srcRoot);
  if (!target || isExemptSubject(target.segments[0], state)) return undefined;
  const subject = target.segments[0];
  return isPublicSubjectFile(target, subject, state.shippedSet)
    ? undefined
    : subject;
}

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

function kernelCalleeName(callee, sourceCode) {
  if (callee.type === "Identifier")
    return isKernelCommandIdentifier(callee, sourceCode)
      ? callee.name
      : undefined;
  return isKernelCommandMember(callee, sourceCode)
    ? callee.property.name
    : undefined;
}

const resolveImporterSubject = (ownSrc, sharedSet) =>
  ownSrc && ownSrc.segments.length >= 2 && !sharedSet.has(ownSrc.segments[0])
    ? ownSrc.segments[0]
    : undefined;

const isCommandFile = (ownSrc, subject) =>
  subject !== undefined && ownSrc.segments.slice(1).join("/") === "command.ts";

const isInterfaceFile = (ownSrc, subject) =>
  subject !== undefined &&
  ownSrc.segments.slice(1).join("/") === `${subject}.ts`;

const shouldCheckDeclarations = (restrict, ownSrc, isCommand, registry, rel) =>
  restrict && ownSrc !== undefined && !isCommand && !registry.has(rel);

function buildSubjectRuleState(context) {
  const {
    shippedFiles = [],
    sharedFolders = ["shared"],
    restrictSubjectCommandImports = true,
    restrictCommandDeclarations = true,
    commandRegistryFiles = defaultCommandRegistryFiles,
  } = context.options[0] ?? {};
  const cwd = resolve(context.cwd);
  const srcRoot = resolve(cwd, "src");
  const absFile = resolve(cwd, context.filename);
  const relFromCwd = relative(cwd, absFile).replaceAll("\\", "/");
  const ownSrc = srcRelativeSegments(srcRoot, absFile);
  const sharedSet = new Set(sharedFolders);
  const importerSubject = resolveImporterSubject(ownSrc, sharedSet);
  const isSubjectCommand = isCommandFile(ownSrc, importerSubject);
  const isSubjectInterface = isInterfaceFile(ownSrc, importerSubject);
  return {
    shippedSet: new Set(shippedFiles),
    sharedSet,
    isSubjectInterface,
    enforcesCommandImports: restrictSubjectCommandImports && isSubjectCommand,
    checkDeclarations: shouldCheckDeclarations(
      restrictCommandDeclarations,
      ownSrc,
      isSubjectCommand,
      new Set(commandRegistryFiles),
      relFromCwd,
    ),
    srcRoot,
    absFile,
    relFromCwd,
    importerSubject,
  };
}

function reportSubjectCommandViolation(context, state, specifier, sourceNode) {
  if (!allowedSubjectCommandImport(specifier, state))
    context.report({
      node: sourceNode,
      messageId: "subjectCommandImport",
      data: { subject: state.importerSubject, specifier },
    });
}

function reportSourceViolation(context, state, sourceNode) {
  const specifier = staticModuleSpecifier(sourceNode);
  if (specifier === undefined) return;
  if (state.enforcesCommandImports) {
    reportSubjectCommandViolation(context, state, specifier, sourceNode);
    return;
  }
  const subject = reachThroughTarget(specifier, state);
  if (subject !== undefined)
    context.report({
      node: sourceNode,
      messageId: "reachThrough",
      data: { specifier, subject },
    });
}

function reportExportSource(context, state, sourceNode) {
  if (state.isSubjectInterface) {
    const specifier = staticModuleSpecifier(sourceNode);
    if (specifier !== undefined) {
      context.report({
        node: sourceNode,
        messageId: "subjectInterfaceBarrel",
        data: { subject: state.importerSubject, specifier },
      });
      return;
    }
  }
  reportSourceViolation(context, state, sourceNode);
}

export default {
  rules: withRuleDocs({
    "subject-interface-imports": {
      meta: {
        type: "problem",
        schema: [
          {
            type: "object",
            properties: {
              shippedFiles: stringArraySchema,
              sharedFolders: stringArraySchema,
              restrictSubjectCommandImports: { type: "boolean" },
              restrictCommandDeclarations: { type: "boolean" },
              commandRegistryFiles: stringArraySchema,
            },
            additionalProperties: false,
          },
        ],
        docs: {
          description:
            "Refuse imports reaching past a Subject interface, non-interface imports in Subject commands, and kernel command declarations outside Subject command files.",
        },
        messages: {
          reachThrough:
            "Import {{specifier}} reaches into Subject folder src/{{subject}}/ past its Subject interface. Repair: import from src/{{subject}}/{{subject}}.ts (or src/{{subject}}/command.ts for the Subject command) instead.",
          subjectCommandImport:
            "Subject command src/{{subject}}/command.ts may import only agent-cli-kernel, src/shared/ or its own Subject interface ./{{subject}}.ts (got {{specifier}}). Repair: move the helper behind ./{{subject}}.ts or src/shared/ and import it from there.",
          commandDeclaration:
            "Kernel {{callee}}(...) declaration in {{file}} belongs in a Subject command file. Repair: move this command declaration into src/<subject>/command.ts and import only its Subject interface there.",
          subjectInterfaceBarrel:
            "Subject interface src/{{subject}}/{{subject}}.ts must define its own exports and never re-export from {{specifier}}. Repair: move the exported definitions into src/{{subject}}/{{subject}}.ts instead of re-exporting them.",
        },
      },
      create(context) {
        if (context.filename === "<input>" || context.filename === "<text>")
          return {};
        const state = buildSubjectRuleState(context);
        const checkSource = (sourceNode) =>
          reportSourceViolation(context, state, sourceNode);
        const checkExportSource = (sourceNode) =>
          reportExportSource(context, state, sourceNode);
        return {
          ImportDeclaration: (node) => checkSource(node.source),
          ImportExpression: (node) => checkSource(node.source),
          ExportNamedDeclaration: (node) => {
            if (node.source) checkExportSource(node.source);
          },
          ExportAllDeclaration: (node) => checkExportSource(node.source),
          CallExpression(node) {
            if (!state.checkDeclarations) return;
            const callee = kernelCalleeName(node.callee, context.sourceCode);
            if (callee !== undefined) {
              context.report({
                node: node.callee,
                messageId: "commandDeclaration",
                data: { callee, file: state.relFromCwd },
              });
            }
          },
        };
      },
    },
  }),
};
