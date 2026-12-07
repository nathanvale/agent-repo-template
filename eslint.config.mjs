import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import antiSlop from "./config/anti-slop-rules.mjs";
import payloadRules from "./config/payload-rules.mjs";
import platformRules from "./config/platform-rules.mjs";
import { ruleDocsUrl } from "./config/rule-docs.mjs";
import templateRules from "./config/template-rules.mjs";
import tseslint from "typescript-eslint";

const glueDocs = ruleDocsUrl("scripts-are-glue");
const subjectInterfaceDocs = ruleDocsUrl("subject-interface-imports");
const shippedSubjectFiles =
  "src/commits/labels.ts src/repository-settings/github-fixture-seam.ts src/repository-settings/github-seam.ts src/repository-settings/ruleset-read.ts src/repository-settings/ruleset-record.ts src/repository-settings/settings-apply.ts src/repository-settings/settings-definition.ts src/repository-settings/settings-drift.ts src/repository-settings/settings-read.ts src/repository-settings/settings-refusal.ts src/repository-settings/workflow-checks.ts".split(
    " ",
  );
const kernelCommandCallees = new Set(["command", "changing"]);
const defaultCommandRegistryFiles = [
  "src/cli.ts",
  "src/front-door-commands.ts",
  "src/commands.ts",
];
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
  return {
    shippedSet: new Set(shippedFiles),
    sharedSet,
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

const subjectInterfaceImports = {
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
      url: subjectInterfaceDocs,
    },
    messages: {
      reachThrough:
        "Import {{specifier}} reaches into Subject folder src/{{subject}}/ past its Subject interface. Repair: import from src/{{subject}}/{{subject}}.ts (or src/{{subject}}/command.ts for the Subject command) instead.",
      subjectCommandImport:
        "Subject command src/{{subject}}/command.ts may import only agent-cli-kernel, src/shared/ or its own Subject interface ./{{subject}}.ts (got {{specifier}}). Repair: move the helper behind ./{{subject}}.ts or src/shared/ and import it from there.",
      commandDeclaration:
        "Kernel {{callee}}(...) declaration in {{file}} belongs in a Subject command file. Repair: move this command declaration into src/<subject>/command.ts and import only its Subject interface there.",
    },
  },
  create(context) {
    if (context.filename === "<input>" || context.filename === "<text>")
      return {};
    const state = buildSubjectRuleState(context);
    const kernelCommandNames = new Set();
    const kernelNamespaces = new Set();
    const checkSource = (sourceNode) =>
      reportSourceViolation(context, state, sourceNode);
    return {
      ImportDeclaration(node) {
        if (state.checkDeclarations)
          collectKernelBindings(node, kernelCommandNames, kernelNamespaces);
        checkSource(node.source);
      },
      ImportExpression: (node) => checkSource(node.source),
      ExportNamedDeclaration: (node) => {
        if (node.source) checkSource(node.source);
      },
      ExportAllDeclaration: (node) => checkSource(node.source),
      CallExpression(node) {
        if (!state.checkDeclarations) return;
        const callee = kernelCalleeName(
          node.callee,
          kernelCommandNames,
          kernelNamespaces,
        );
        if (callee !== undefined)
          context.report({
            node: node.callee,
            messageId: "commandDeclaration",
            data: { callee, file: state.relFromCwd },
          });
      },
    };
  },
};
const bunBuiltInReaders =
  "yaml js-yaml smol-toml @iarna/toml toml jsonc-parser json5 strip-json-comments".split(
    " ",
  );
const bunBuiltInReaderMessage =
  "Use Bun's built-in reader: Bun.YAML, Bun.TOML or Bun.JSONC.";
const glueRepair =
  "Repair: move the logic into a front-door command (src/cli.ts), whose refusal carries its own repair, and call that command from here.";
const glueMaxLines = 20;
const glueLogicNodes =
  "IfStatement ConditionalExpression LogicalExpression SwitchStatement TryStatement ForStatement ForInStatement ForOfStatement WhileStatement DoWhileStatement FunctionDeclaration FunctionExpression ArrowFunctionExpression ClassDeclaration ClassExpression".split(
    " ",
  );
const glueRecordedPaths = JSON.parse(
  readFileSync(new URL("./glue-recorded.json", import.meta.url), "utf8"),
).hits.map((hit) => hit.path);

const scriptsAreGlue = {
  meta: {
    type: "problem",
    schema: [],
    docs: {
      description: `scripts/ holds only thin glue that calls front-door commands: no exit codes, no throw, no logic, at most ${String(glueMaxLines)} lines.`,
      url: glueDocs,
    },
    messages: {
      exit: `scripts/ is glue and never sets an exit code (process.{{member}}). ${glueRepair}`,
      throw: `scripts/ is glue and never throws. ${glueRepair}`,
      logic: `scripts/ is glue and holds no logic ({{kind}}). ${glueRepair}`,
      length: `scripts/ glue is at most ${String(glueMaxLines)} lines; this file has {{lines}}. ${glueRepair}`,
    },
  },
  create(context) {
    const logic = Object.fromEntries(
      glueLogicNodes.map((kind) => [
        kind,
        (node) => context.report({ node, messageId: "logic", data: { kind } }),
      ]),
    );
    return {
      ...logic,
      Program(node) {
        const all = context.sourceCode.lines;
        const lines = all.at(-1) === "" ? all.length - 1 : all.length;
        if (lines > glueMaxLines)
          context.report({
            node,
            messageId: "length",
            data: { lines: String(lines) },
          });
      },
      ThrowStatement(node) {
        context.report({ node, messageId: "throw" });
      },
      MemberExpression(node) {
        const member = node.computed ? node.property.value : node.property.name;
        if (node.object.name === "process" && /^exit(Code)?$/.test(member))
          context.report({ node, messageId: "exit", data: { member } });
      },
    };
  },
};

const localRules = {
  rules: {
    ...templateRules.rules,
    ...platformRules.rules,
    ...payloadRules.rules,
    "scripts-are-glue": scriptsAreGlue,
    "subject-interface-imports": subjectInterfaceImports,
  },
};

export default defineConfig(
  {
    ignores:
      "node_modules dist coverage .fallow .worktrees .review generated-repository"
        .split(" ")
        .map((dir) => `${dir}/**`),
  },
  { linterOptions: { noInlineConfig: true } },
  {
    files: ["**/*.ts"],
    extends: [
      js.configs.recommended,
      ...tseslint.configs.recommendedTypeChecked,
    ],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "error",
      "no-console": "error",
    },
  },
  {
    files: ["**/*.{ts,mts,cts,mjs}"],
    plugins: { repository: localRules },
    rules: {
      "repository/no-comments": "error",
      "repository/no-host-path-literal": "error",
    },
  },
  {
    files: ["**/*.ts.txt"],
    languageOptions: { parser: tseslint.parser },
    plugins: { repository: localRules },
    rules: { "repository/no-comments": "error" },
  },
  {
    files: ["src/cli.ts", "src/pin-*.ts", "src/doctor.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[object.name='process'][property.name='stdout']",
          message:
            "Route handlers must not write to process.stdout directly. Return message and data through context.result so the kernel renders the single result.",
        },
      ],
    },
  },

  {
    files: ["src/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}"],
    plugins: { repository: localRules },
    rules: {
      "repository/no-loose-source-with-subjects": [
        "error",
        { exemptFiles: ["cli.ts", "commands.ts", "front-door-commands.ts"] },
      ],
    },
  },
  {
    files: [
      "src/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
      "scripts/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
      "tests/**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx}",
    ],
    plugins: { repository: localRules },
    rules: {
      "repository/subject-interface-imports": [
        "error",
        {
          shippedFiles: shippedSubjectFiles,
          sharedFolders: ["shared"],
          restrictSubjectCommandImports: true,
          restrictCommandDeclarations: true,
          commandRegistryFiles: [
            "src/cli.ts",
            "src/front-door-commands.ts",
            "src/commands.ts",
          ],
        },
      ],
    },
  },
  {
    files: ["src/**/*.ts", "scripts/**/*.ts"],
    plugins: { repository: localRules },
    rules: {
      "repository/no-locale-compare": "error",
      "repository/no-in-operator": "error",
    },
  },
  {
    files: ["scripts/**/*.{ts,mts,cts,js,mjs,cjs}"],
    ignores: glueRecordedPaths,
    plugins: { repository: localRules },
    rules: { "repository/scripts-are-glue": "error" },
  },
  {
    files: ["tests/**/*.{ts,mts,cts}"],
    plugins: { repository: localRules },
    rules: {
      "repository/require-to-throw-message": "error",
      "repository/tests-use-test-folder": "error",
      "repository/tests-no-sleep": "error",
    },
  },
  {
    files: ["**/*.{mts,cts,tsx,jsx}"],
    languageOptions: { parser: tseslint.parser },
  },
  {
    files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
    ignores:
      ".agent .agents .claude .codex .continue .cursor .gemini .opencode .pi .roo .windsurf"
        .split(" ")
        .map((dir) => `${dir}/**`),
    plugins: { "anti-slop": antiSlop },
    rules: {
      "anti-slop/no-chained-type-assertions": "error",
      "anti-slop/no-accumulating-spread": "error",
      "anti-slop/no-widen-then-assert": "error",
      "anti-slop/no-unknown-type-aliases": "error",
      "anti-slop/no-module-mocking": "error",
      "anti-slop/no-reduce-accumulator-copy": "error",
    },
  },
  {
    files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: bunBuiltInReaders.map((name) => ({
            name,
            message: bunBuiltInReaderMessage,
          })),
          patterns: [
            {
              group: bunBuiltInReaders.map((name) => `${name}/*`),
              message: bunBuiltInReaderMessage,
            },
          ],
        },
      ],
    },
  },
  {
    files: ["**/*.{ts,mts,cts}"],
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { args: "all", argsIgnorePattern: "^_" },
      ],
    },
  },
);
