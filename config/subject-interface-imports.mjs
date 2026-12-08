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

function addKernelSpecifier(spec, commandNames, namespaces) {
  if (spec.importKind === "type") return;
  if (spec.type === "ImportNamespaceSpecifier") namespaces.add(spec.local.name);
  else if (isNamedKernelCommand(spec)) commandNames.add(spec.local.name);
}

function collectKernelBindings(node, commandNames, namespaces) {
  if (node.importKind === "type" || node.source.value !== "agent-cli-kernel")
    return;
  for (const spec of node.specifiers)
    addKernelSpecifier(spec, commandNames, namespaces);
}

const isKernelNamespaceMember = (callee, namespaces) =>
  callee.type === "MemberExpression" &&
  !callee.computed &&
  callee.object.type === "Identifier" &&
  namespaces.has(callee.object.name);

const isKernelMemberCall = (callee, namespaces) =>
  isKernelNamespaceMember(callee, namespaces) &&
  kernelCommandCallees.has(callee.property.name);

function kernelCalleeName(callee, commandNames, namespaces) {
  if (callee.type === "Identifier" && commandNames.has(callee.name))
    return callee.name;
  return isKernelMemberCall(callee, namespaces)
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

const destructuredKernelName = (prop) =>
  prop.type === "Property" && !prop.computed && prop.key.type === "Identifier"
    ? prop.key.name
    : undefined;

function collectDestructuredKernelBinding(prop, bindings) {
  if (
    kernelCommandCallees.has(destructuredKernelName(prop)) &&
    prop.value.type === "Identifier"
  )
    bindings.add(prop.value.name);
}

function reportDynamicKernelCalls(context, state, candidateCalls, bindings) {
  for (const call of candidateCalls) {
    if (bindings.has(call.callee.name))
      context.report({
        node: call.callee,
        messageId: "commandDeclaration",
        data: { callee: call.callee.name, file: state.relFromCwd },
      });
  }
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
        const kernelCommandNames = new Set();
        const kernelNamespaces = new Set();
        const dynamicKernelBindings = new Set();
        const candidateCalls = [];
        let hasDynamicKernelImport = false;
        const checkSource = (sourceNode) =>
          reportSourceViolation(context, state, sourceNode);
        const checkExportSource = (sourceNode) =>
          reportExportSource(context, state, sourceNode);
        return {
          ImportDeclaration(node) {
            if (state.checkDeclarations)
              collectKernelBindings(node, kernelCommandNames, kernelNamespaces);
            checkSource(node.source);
          },
          ImportExpression(node) {
            if (
              state.checkDeclarations &&
              staticModuleSpecifier(node.source) === "agent-cli-kernel"
            )
              hasDynamicKernelImport = true;
            checkSource(node.source);
          },
          ObjectPattern(node) {
            if (!state.checkDeclarations) return;
            for (const prop of node.properties)
              collectDestructuredKernelBinding(prop, dynamicKernelBindings);
          },
          ExportNamedDeclaration: (node) => {
            if (node.source) checkExportSource(node.source);
          },
          ExportAllDeclaration: (node) => checkExportSource(node.source),
          CallExpression(node) {
            if (!state.checkDeclarations) return;
            const callee = kernelCalleeName(
              node.callee,
              kernelCommandNames,
              kernelNamespaces,
            );
            if (callee !== undefined) {
              context.report({
                node: node.callee,
                messageId: "commandDeclaration",
                data: { callee, file: state.relFromCwd },
              });
              return;
            }
            if (node.callee.type === "Identifier") candidateCalls.push(node);
          },
          "Program:exit"() {
            if (state.checkDeclarations && hasDynamicKernelImport)
              reportDynamicKernelCalls(
                context,
                state,
                candidateCalls,
                dynamicKernelBindings,
              );
          },
        };
      },
    },
  }),
};
