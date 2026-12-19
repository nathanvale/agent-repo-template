import ts from "typescript";
import { withRuleDocs } from "./rule-docs.mjs";
import { knownString, origin, propertyName } from "./value-origin.mjs";

const prototypeOwners = new Set([
  "Object",
  "Function",
  "CallableFunction",
  "NewableFunction",
]);

function typeServices(context) {
  const services = context.sourceCode.parserServices;
  return services?.program ? services : undefined;
}

function members(type) {
  return type.isUnion() ? type.types : [type];
}

function stable(node) {
  if (node.type === "Identifier" || node.type === "Literal") return true;
  return node.type === "TemplateLiteral" && node.expressions.length === 0;
}

function named(member, name) {
  const { property } = member;
  if (!member.computed)
    return property.type === "Identifier" && property.name === name;
  if (property.type === "Literal") return property.value === name;
  if (property.type !== "TemplateLiteral" || property.expressions.length > 0)
    return false;
  const [{ value }] = property.quasis;
  return (value.cooked ?? value.raw) === name;
}

function taken(scope) {
  const names = new Set();
  const below = (inner) => {
    for (const variable of inner.variables) names.add(variable.name);
    for (const reference of inner.references)
      names.add(reference.identifier.name);
    inner.childScopes.forEach(below);
  };
  below(scope);
  for (let upper = scope.upper; upper; upper = upper.upper)
    for (const variable of upper.variables) names.add(variable.name);
  return names;
}

function fresh(names, base) {
  let name = base;
  for (let count = 2; names.has(name); count += 1) name = `${base}${count}`;
  names.add(name);
  return name;
}

const strictTextRepair =
  "Repair: read with readRootedText or decode with decodeStrict from strict-text.ts, and parse JSON with parseStrictJson (bytes) or parseStrictJsonText (text), which drop one leading byte-order mark as .json() does.";
const gitPathListRepair =
  "Repair: list paths with gitPathList from branch-changes.ts.";
const decodingCalls = new Set([
  "readFileSync",
  "readFile",
  "readlinkSync",
  "readlink",
  "realpathSync",
  "realpath",
  "toString",
  "setEncoding",
  "createReadStream",
  "execFileSync",
  "execSync",
  "spawnSync",
  "exec",
  "execFile",
  "spawn",
]);
const wholeBodyTypes = new Set([
  "BunFile",
  "Response",
  "Request",
  "Blob",
  "File",
  "Body",
  "ReadableStream",
  "BuildArtifact",
]);
const byteBufferTypes = new Set(["Buffer", "NonSharedBuffer", "Uint8Array"]);
const gitPathListFlags = new Set(["ls-files", "ls-tree", "--name-only"]);

function isOwnerFile(filename, name) {
  const normalized = String(filename ?? "").replaceAll("\\", "/");
  return normalized === name || normalized.endsWith(`/${name}`);
}

function utf8EncodingValue(context, node) {
  const value = knownString(context, node);
  return value !== undefined && /^utf-?8$/i.test(value) ? value : undefined;
}

function callName(context, callee) {
  const resolved = origin(context, callee);
  if (resolved?.name !== undefined) {
    if (resolved.name === "native" && callee.type === "MemberExpression") {
      return callName(context, callee.object);
    }
    return resolved.name;
  }
  if (callee.type === "Identifier") return callee.name;
  if (callee.type !== "MemberExpression") return undefined;
  const prop = propertyName(callee, context);
  if (prop === "native" && callee.object.type === "MemberExpression") {
    return callName(context, callee.object);
  }
  return prop;
}

function encodingPropertyValue(context, objectNode) {
  for (const prop of objectNode.properties) {
    if (prop.type !== "Property") continue;
    const key = prop.computed
      ? knownString(context, prop.key)
      : prop.key.type === "Literal" && typeof prop.key.value === "string"
        ? prop.key.value
        : prop.key.name;
    if (key === "encoding") {
      const encoding = utf8EncodingValue(context, prop.value);
      if (encoding !== undefined) return { node: prop.value, encoding };
    }
  }
  return undefined;
}

function symbolMatches(type, names) {
  const symbolName = type.getSymbol()?.getName();
  const aliasName = type.aliasSymbol?.getName();
  return (
    (symbolName !== undefined && names.has(symbolName)) ||
    (aliasName !== undefined && names.has(aliasName))
  );
}

function baseTypesMatch(type, checker, names, seen) {
  const apparent = checker.getApparentType(type);
  if (apparent !== type && typeHasName(apparent, checker, names, seen)) {
    return true;
  }
  if (!apparent.isClassOrInterface()) return false;
  return checker
    .getBaseTypes(apparent)
    .some((base) => typeHasName(base, checker, names, seen));
}

function typeHasName(type, checker, names, seen = new Set()) {
  if (!type || seen.has(type)) return false;
  seen.add(type);
  if (type.isUnionOrIntersection()) {
    return type.types.some((member) =>
      typeHasName(member, checker, names, seen),
    );
  }
  return (
    symbolMatches(type, names) || baseTypesMatch(type, checker, names, seen)
  );
}

export default {
  rules: withRuleDocs({
    "no-lossy-text-encoding": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          lossyEncoding: `Lossy UTF-8 decoding with {{encoding}} replaces invalid bytes with U+FFFD. ${strictTextRepair}`,
        },
      },
      create(context) {
        return {
          CallExpression(node) {
            const name = callName(context, node.callee);
            if (name === undefined || !decodingCalls.has(name)) return;
            for (const arg of node.arguments) {
              const encoding = utf8EncodingValue(context, arg);
              if (encoding !== undefined) {
                context.report({
                  node: arg,
                  messageId: "lossyEncoding",
                  data: { encoding: JSON.stringify(encoding) },
                });
                continue;
              }
              if (arg.type === "ObjectExpression") {
                const found = encodingPropertyValue(context, arg);
                if (found !== undefined) {
                  context.report({
                    node: found.node,
                    messageId: "lossyEncoding",
                    data: { encoding: JSON.stringify(found.encoding) },
                  });
                }
              }
            }
          },
        };
      },
    },
    "decoder-owner": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          decoderOwner: `Constructing TextDecoder outside strict-text.ts duplicates or weakens UTF-8 decoding. ${strictTextRepair}`,
        },
      },
      create(context) {
        if (isOwnerFile(context.filename, "strict-text.ts")) return {};
        return {
          NewExpression(node) {
            const resolved = origin(context, node.callee);
            const isTextDecoder =
              resolved?.name === "TextDecoder" ||
              (node.callee.type === "Identifier" &&
                node.callee.name === "TextDecoder") ||
              (node.callee.type === "MemberExpression" &&
                propertyName(node.callee, context) === "TextDecoder");
            if (isTextDecoder) {
              context.report({ node, messageId: "decoderOwner" });
            }
          },
        };
      },
    },
    "no-whole-body-text": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          wholeBody: `Whole-body .{{method}}() decodes untrusted bytes lossily with U+FFFD replacement. ${strictTextRepair}`,
        },
      },
      create(context) {
        const services = typeServices(context);
        if (!services) return {};
        const checker = services.program.getTypeChecker();
        return {
          "CallExpression[callee.type='MemberExpression'][arguments.length=0]"(
            node,
          ) {
            const method = named(node.callee, "text")
              ? "text"
              : named(node.callee, "json")
                ? "json"
                : undefined;
            if (method === undefined) return;
            const receiverType = services.getTypeAtLocation(node.callee.object);
            if (!typeHasName(receiverType, checker, wholeBodyTypes)) return;
            context.report({
              node,
              messageId: "wholeBody",
              data: { method },
            });
          },
        };
      },
    },
    "no-lossy-buffer-text": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          lossyBuffer: `Calling .toString() on a byte buffer decodes UTF-8 lossily with U+FFFD replacement. ${strictTextRepair}`,
        },
      },
      create(context) {
        const services = typeServices(context);
        if (!services) return {};
        const checker = services.program.getTypeChecker();
        return {
          "CallExpression[callee.type='MemberExpression'][arguments.length=0]"(
            node,
          ) {
            if (!named(node.callee, "toString")) return;
            const receiverType = services.getTypeAtLocation(node.callee.object);
            if (!typeHasName(receiverType, checker, byteBufferTypes)) return;
            context.report({ node, messageId: "lossyBuffer" });
          },
        };
      },
    },
    "git-path-list-owner": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          gitPathList: `Listing Git paths with {{flag}} outside branch-changes.ts risks missing -z or trimming filenames. ${gitPathListRepair}`,
        },
      },
      create(context) {
        if (isOwnerFile(context.filename, "branch-changes.ts")) return {};
        const reportFlags = (nodes) => {
          for (const element of nodes) {
            const flag = knownString(context, element);
            if (flag !== undefined && gitPathListFlags.has(flag)) {
              context.report({
                node: element,
                messageId: "gitPathList",
                data: { flag: JSON.stringify(flag) },
              });
            }
          }
        };
        return {
          ArrayExpression(node) {
            if (
              node.parent?.type === "CallExpression" &&
              callName(context, node.parent.callee) === "gitPathList" &&
              node.parent.arguments[1] === node
            ) {
              return;
            }
            reportFlags(node.elements);
          },
          CallExpression(node) {
            if (callName(context, node.callee) === "gitPathList") return;
            reportFlags(node.arguments);
          },
        };
      },
    },
    "no-in-operator": {
      meta: {
        type: "problem",
        schema: [],
        messages: {
          in: "{{key}} is not declared on this type, and {{how}} also finds inherited members such as toString, so a payload passes a check for a key it never had; check own data and read it into a place typed unknown. Repair: (Object.hasOwn({{target}}, {{key}}) ? Reflect.get({{target}}, {{key}}) : undefined)",
          inBound:
            "{{key}} is not declared on this type, and {{how}} also finds inherited members such as toString; a second evaluation of {{target}} or {{key}} may yield another value, so bind both once, in the order {{how}} evaluates them, then read the own value into a place typed unknown. Repair: {{bindings}} const {{ownName}}: unknown = Object.hasOwn({{targetName}}, {{keyName}}) ? Reflect.get({{targetName}}, {{keyName}}) : undefined;",
          forIn:
            "for...in also walks inherited enumerable keys. Repair: for ({{binding}} of Object.keys({{target}}))",
        },
      },
      create(context) {
        const services = typeServices(context);
        if (!services) return {};
        const { program } = services;
        const checker = program.getTypeChecker();
        const text = (node) => context.sourceCode.getText(node);
        // Platform: Every object type resolves the Object.prototype members, and
        // every function type the Function.prototype ones, so a key found
        // only there is inherited, not declared.
        const inherited = (declaration) =>
          ts.isInterfaceDeclaration(declaration.parent) &&
          prototypeOwners.has(declaration.parent.name.text) &&
          program.isSourceFileDefaultLibrary(declaration.getSourceFile());
        const own = (symbol) =>
          symbol !== undefined &&
          !(
            symbol.declarations?.length && symbol.declarations.every(inherited)
          );
        const propertyOf = (type, key) => {
          if (key.isStringLiteral() || key.isNumberLiteral())
            return checker.getPropertyOfType(type, String(key.value));
          if (key.flags & ts.TypeFlags.UniqueESSymbol)
            return checker
              .getPropertiesOfType(type)
              .find((property) => property.escapedName === key.escapedName);
          return undefined;
        };
        const declared = (keyNode, targetNode) => {
          const keys = members(services.getTypeAtLocation(keyNode));
          const targets = members(
            services.getTypeAtLocation(targetNode),
          ).flatMap((type) => members(checker.getApparentType(type)));
          return keys.every((key) =>
            targets.some((type) => own(propertyOf(type, key))),
          );
        };
        const check = (node, keyNode, targetNode, how) => {
          if (declared(keyNode, targetNode)) return;
          const data = { key: text(keyNode), target: text(targetNode), how };
          if (stable(keyNode) && stable(targetNode)) {
            context.report({ node, messageId: "in", data });
            return;
          }
          const names = taken(context.sourceCode.getScope(node));
          const keyName = fresh(names, "key");
          const targetName = fresh(names, "target");
          const ownName = fresh(names, "own");
          const key = `const ${keyName} = ${data.key};`;
          const target = `const ${targetName} = ${data.target};`;
          const bindings =
            how === "Reflect.has" ? `${target} ${key}` : `${key} ${target}`;
          context.report({
            node,
            messageId: "inBound",
            data: { ...data, bindings, keyName, targetName, ownName },
          });
        };
        return {
          "BinaryExpression[operator='in']:not([left.type='PrivateIdentifier'])"(
            node,
          ) {
            check(node, node.left, node.right, "the in operator");
          },
          "CallExpression[callee.type='MemberExpression'][callee.object.name='Reflect'][arguments.length=2]"(
            node,
          ) {
            if (named(node.callee, "has"))
              check(node, node.arguments[1], node.arguments[0], "Reflect.has");
          },
          ForInStatement(node) {
            context.report({
              node,
              messageId: "forIn",
              data: { binding: text(node.left), target: text(node.right) },
            });
          },
        };
      },
    },
  }),
};
