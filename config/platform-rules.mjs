import { withRuleDocs } from "./rule-docs.mjs";
import {
  bareParent,
  importedName,
  propertyOrigin,
  origin,
  patternPropertyKey,
  scopeEntry,
} from "./value-origin.mjs";

const fsOpeners = new Set([
  "readFileSync",
  "writeFileSync",
  "openSync",
  "copyFileSync",
  "createReadStream",
  "createWriteStream",
  "appendFileSync",
  "readFile",
  "writeFile",
  "appendFile",
  "open",
]);

const fsPromisesOpeners = new Set([
  "readFile",
  "writeFile",
  "appendFile",
  "open",
]);

const bunOpeners = new Set(["file", "write"]);

const openerSets = new Map([
  ["fs", fsOpeners],
  ["fs/promises", fsPromisesOpeners],
  ["bun", bunOpeners],
]);

function normalizeModule(source) {
  return typeof source === "string" ? source.replace(/^node:/, "") : undefined;
}

function restrictedOpener(target) {
  if (!target?.module || typeof target.name !== "string") return undefined;
  const set = openerSets.get(target.module);
  if (!set?.has(target.name)) return undefined;
  return target.module === "bun"
    ? `Bun.${target.name}`
    : `${target.module}.${target.name}`;
}

function outermostValue(node) {
  const outer = bareParent(node);
  const parent = outer.parent;
  return parent?.type === "ChainExpression" ||
    (parent?.type === "SequenceExpression" &&
      parent.expressions.at(-1) === outer)
    ? outermostValue(parent)
    : outer;
}

function reachedByCall(context, node, seen = new Set()) {
  const outer = outermostValue(node);
  const parent = outer.parent;
  if (parent?.type === "CallExpression")
    return (
      parent.callee === outer &&
      restrictedOpener(origin(context, outer)) !== undefined
    );
  return (
    parent?.type === "VariableDeclarator" &&
    parent.init === outer &&
    parent.id.type === "Identifier" &&
    hasCallReference(context, parent.id, seen)
  );
}

function otherReferences(context, identifier) {
  return (scopeEntry(context, identifier)?.references ?? [])
    .map((ref) => ref.identifier)
    .filter((node) => node !== identifier);
}

function hasCallReference(context, identifier, seen = new Set()) {
  if (seen.has(identifier)) return false;
  seen.add(identifier);
  return otherReferences(context, identifier).some((node) =>
    reachedByCall(context, node, seen),
  );
}

function isTypeofOperand(node) {
  const { parent } = outermostValue(node);
  return parent?.type === "UnaryExpression" && parent.operator === "typeof";
}

function needsNoReport(context, identifier) {
  const uses = otherReferences(context, identifier);
  return (
    (uses.length > 0 && uses.every(isTypeofOperand)) ||
    hasCallReference(context, identifier)
  );
}

function reportDirectAccess(context, node, opener) {
  if (opener !== undefined) {
    context.report({
      node,
      messageId: "directAccess",
      data: { opener },
    });
  }
}

function reportPattern(context, base, pattern) {
  for (const property of pattern.properties) {
    if (property.type !== "Property") continue;
    const name = patternPropertyKey(property, context);
    if (name === undefined) continue;
    const target = propertyOrigin(base, name);
    const value =
      property.value.type === "AssignmentPattern"
        ? property.value.left
        : property.value;
    if (value.type === "ObjectPattern") {
      reportPattern(context, target, value);
      continue;
    }
    const opener = restrictedOpener(target);
    if (opener === undefined) continue;
    if (value.type === "Identifier" && needsNoReport(context, value)) continue;
    reportDirectAccess(context, property, opener);
  }
}

function namespaceOpener(target) {
  return openerSets.has(target.module) && target.name === undefined
    ? `${target.module}.*`
    : undefined;
}

function reportExportSpecifier(context, moduleName, specifier) {
  if (specifier.exportKind === "type") return;
  const target = propertyOrigin(
    { module: moduleName },
    specifier.local.name ?? specifier.local.value,
  );
  reportDirectAccess(
    context,
    specifier,
    restrictedOpener(target) ?? namespaceOpener(target),
  );
}

const hostRoots =
  /^\/(?:private|usr|var|tmp|etc|opt|Users|home|Library|System)(?:\/|$)/;

const platformNames =
  "APFS Biome Bun bun bun-types Darwin ESLint ext4 Fallow git Git GitHub JavaScript launchd libc Linux LogTape macOS Node npm POSIX systemd tsc tsgo TypeScript Ubuntu Unix V8 Windows AbortController AbortSignal ArrayBuffer instanceof Map Proxy queueMicrotask ReadableStream setImmediate setInterval setTimeout structuredClone TextDecoder TextEncoder typeof Uint8Array WeakMap WeakRef".split(
    " ",
  );
const platformMechanisms =
  "compiler, decoder, event loop, file system, filesystem, fsync, hard link, promise, rename, runner, runtime, symbolic link".split(
    ", ",
  );
const escaped = (text) => text.replace(/[.+-]/g, "\\$&");
export const platformForms = [
  new RegExp(
    String.raw`(?<![\w.-])(?:${platformNames.map(escaped).join("|")})(?![\w-])`,
  ),
  new RegExp(String.raw`\b(?:${platformMechanisms.join("|")})s?\b`, "i"),
  /<[\w/]+\.h>/,
  /\b(?:E[A-Z]{3,}|SIG[A-Z]{2,}|O_[A-Z]+|errno)\b/,
  /\b[a-z_]+\(\d\)/,
  /\/proc\b|\/dev\//,
  /\b(?:Object|Function|Array|Math|Date|JSON|Reflect|Promise|Symbol|Intl|Number|String)\.\w/,
  /\bnode:[a-z_/]+|\b[a-z]+Sync\b|\bprocess\.[a-z]+/,
];

export default {
  rules: withRuleDocs({
    "no-host-path-literal": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          host: '"{{path}}" names a folder on one host\'s filesystem, so the code fails on the other OS: /private/tmp exists only on macOS, and what sits under /usr/share differs between hosts. Repair: make a scratch folder with testFolder(prefix) from tests/support/test-folder.ts, or derive the system path from the host and check its precondition with a test-owned read.',
        },
      },
      create(context) {
        const report = (node, path) => {
          if (hostRoots.test(path))
            context.report({ node, messageId: "host", data: { path } });
        };
        return {
          Literal(node) {
            if (typeof node.value === "string") report(node, node.value);
          },
          TemplateLiteral(node) {
            report(
              node,
              node.quasis[0].value.cooked ?? node.quasis[0].value.raw,
            );
          },
        };
      },
    },
    "rooted-file-reads": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          directAccess:
            "Direct file access with {{opener}} bypasses the rooted file reader. Repair: read text with readRootedText from strict-text.ts, or bytes with readRootedFile from agent-cli-kernel/rooted-file; write with writeRootedFile, whose failed and unconfirmed results every caller must handle.",
        },
      },
      create(context) {
        return {
          CallExpression(node) {
            const opener = restrictedOpener(origin(context, node.callee));
            if (opener !== undefined) {
              context.report({
                node,
                messageId: "directAccess",
                data: { opener },
              });
            }
          },
          ImportSpecifier(node) {
            if (
              node.importKind === "type" ||
              node.parent?.importKind === "type"
            )
              return;
            const mod = normalizeModule(node.parent?.source?.value);
            const name = importedName(node);
            const opener = restrictedOpener({ module: mod, name });
            if (opener === undefined) return;
            if (needsNoReport(context, node.local)) return;
            context.report({
              node,
              messageId: "directAccess",
              data: { opener },
            });
          },
          MemberExpression(node) {
            const opener = restrictedOpener(origin(context, node));
            if (opener === undefined || isTypeofOperand(node)) return;
            if (reachedByCall(context, node)) return;
            reportDirectAccess(context, node, opener);
          },
          ExportAllDeclaration(node) {
            if (node.exportKind === "type") return;
            reportDirectAccess(
              context,
              node,
              namespaceOpener({ module: normalizeModule(node.source.value) }),
            );
          },
          ExportNamedDeclaration(node) {
            if (node.exportKind === "type") return;
            const mod = normalizeModule(node.source?.value);
            if (!mod) return;
            for (const specifier of node.specifiers) {
              reportExportSpecifier(context, mod, specifier);
            }
          },
          VariableDeclarator(node) {
            if (node.id.type !== "ObjectPattern" || !node.init) return;
            const base = origin(context, node.init);
            if (!base?.module || base.name !== undefined) return;
            reportPattern(context, base, node.id);
          },
        };
      },
    },
  }),
};
