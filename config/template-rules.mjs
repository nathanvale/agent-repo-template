import { readdirSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { withRuleDocs } from "./rule-docs.mjs";
const set = (s) => new Set(s.split(" "));
const entrySourceFiles = set("cli.ts commands.ts front-door-commands.ts");
const localeNames = set("localeCompare Collator");
const folding = set("TemplateLiteral BinaryExpression");
const comma = { type: "Literal", value: "," };
const plainMarkers = ["Platform", "Interface"];
const safetyMarker = "SAFETY";
const commentMarker = new RegExp(`^(?:${plainMarkers.join("|")}):`);
const safetyJustification = new RegExp(`^${safetyMarker}:\\s*\\S`);
const acceptedDecision = /accepted decisions?\b/i;
const decisionId = String.raw`\b[A-Z][A-Z0-9]*-?\d+[a-z]?\b`;
const rulingDate = String.raw`\b\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}\b`;
const decisionCitation = new RegExp(
  String.raw`[Aa]ccepted\s+decisions?\s+(?:${decisionId}|\([^)]*?(?:${decisionId}|${rulingDate}|\bquestion\s+\d+\b))`,
);
const platformNames =
  "APFS Biome Bun bun bun-types Darwin ESLint ext4 Fallow git Git GitHub JavaScript launchd libc Linux LogTape macOS Node npm POSIX systemd tsc tsgo TypeScript Ubuntu Unix V8 Windows AbortController AbortSignal ArrayBuffer instanceof Map Proxy queueMicrotask ReadableStream setImmediate setInterval setTimeout structuredClone TextDecoder TextEncoder typeof Uint8Array WeakMap WeakRef".split(
    " ",
  );
const platformMechanisms =
  "compiler, decoder, event loop, file system, filesystem, fsync, hard link, promise, rename, runner, runtime, symbolic link".split(
    ", ",
  );
const escaped = (text) => text.replace(/[.+-]/g, "\\$&");
const platformForms = [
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
const directives = [
  [/^@ts-check$/, /^/],
  [/^@ts-(?:expect-error|ignore|nocheck)/, /^@ts-[\w-]+(?![\w-]).*\p{L}/u],
  [/^fallow-ignore(?:-next-line|-file)?(?![\w-])/, /\s-{2,}\s.*\p{L}/u],
  [/^biome-ignore(?:-all)?\s+format:/, /:.*\p{L}/u],
];
const candidate =
  /^[\s/*]*(?:(@ts-|(?:biome|fallow)-ignore)|(?:eslint(?:-enable|-disable(?:(?:-next)?-line)?)?|exported|globals?)(?:\s|$))/m;
const refusals = {
  comment: {
    problem: "A comment reads as permission, and the next agent builds on it.",
    repair: "",
  },
  reason: {
    problem:
      "Without its exact form, its own line and a reason in words, nobody can tell whether this directive holds.",
    repair:
      "give the reason after the directive, alone on its line (fallow-ignore-next-line kind -- reason, @ts-expect-error reason, biome-ignore format: reason; Biome's linter is off here, so delete biome-ignore lint) or fix what it suppresses and ",
  },
  eslint: {
    problem:
      "ESLint inline configuration is off here, so this changes nothing.",
    repair:
      "delete it and fix what ESLint reports; for anything else it says, ",
  },
  platform: {
    problem:
      "This Platform: comment names no platform or tool to check it against.",
    repair:
      "name the platform or tool the fact belongs to (for example Bun, git, macOS, Linux, POSIX, TypeScript or a JavaScript built-in such as Map); if the fact is about this repository's own code, ",
  },
  decision: {
    problem: "This comment names an accepted decision but cites none.",
    repair:
      "cite the decision by its id or ruling date right after the words (accepted decision N4a, or Accepted decision (repository owner, 19 November 2026, 12:08 AEDT), or Accepted decision (Command Contract 3 question 4)); if no ruling exists, ",
  },
};
const castOwners = set(
  "ExpressionStatement PropertyDefinition ReturnStatement ThrowStatement VariableDeclaration",
);

const rule = (messages, create) => ({
  meta: { type: "problem", schema: [], messages },
  create,
});
const throwRepair =
  'Repair: pass the message or the cause that the test\'s name gives, as in .toThrow("Duplicate command identity.").';

function constantText(c, n, d = 0) {
  return n && d <= 8 ? folders[n.type]?.(c, n, d + 1) : undefined;
}
function foldAll(c, ns, d) {
  const parts = ns.map((n) => constantText(c, n, d));
  return parts.includes(undefined) ? undefined : parts;
}

const folders = {
  Literal: (_, n) => (typeof n.value === "string" ? n.value : undefined),
  TemplateLiteral: (c, n, d) =>
    foldAll(c, n.expressions, d)
      ?.map((p, i) => n.quasis[i].value.cooked + p)
      .concat(n.quasis.at(-1).value.cooked)
      .join(""),
  BinaryExpression: (c, n, d) =>
    n.operator === "+" ? foldAll(c, [n.left, n.right], d)?.join("") : undefined,
  CallExpression(c, { callee, arguments: a }, d) {
    const l = callee.property?.name === "join" ? callee.object : undefined;
    if (l?.type !== "ArrayExpression") return undefined;
    const p = foldAll(c, [...a, comma, ...l.elements], d);
    return p?.slice(a.length + 1).join(p[0]);
  },
  Identifier(c, n, d) {
    const v = lookup(c, n)?.defs[0];
    return v?.parent?.kind === "const" && v.node.id === v.name
      ? constantText(c, v.node.init, d)
      : undefined;
  },
};

const outermost = (c, n) =>
  !folding.has(n.parent?.type) || constantText(c, n.parent) === undefined;
const testFolderOwner = "/tests/support/test-folder.ts";
const folderCalls = set("tmpdir mkdtemp mkdtempSync");
const timerPromises = set("node:timers/promises timers/promises");
const bunSleeps = set("sleep sleepSync");
const typeWrappers = set(
  "TSAsExpression TSSatisfiesExpression TSNonNullExpression TSTypeAssertion TSInstantiationExpression",
);
const bare = (n) => (typeWrappers.has(n?.type) ? bare(n.expression) : n);
const isUndefined = (n) =>
  (n.type === "Identifier" && n.name === "undefined") ||
  (n.type === "UnaryExpression" && n.operator === "void");
const isFunction = (n) =>
  n?.type === "ArrowFunctionExpression" || n?.type === "FunctionExpression";
const onlyCall = ({ body: b }) => {
  const e =
    b.type === "BlockStatement"
      ? b.body.length === 1 && b.body[0].expression
      : b;
  return e?.type === "CallExpression" ? e : undefined;
};
const propertyName = (n) =>
  n.computed
    ? typeof n.property.value === "string"
      ? n.property.value
      : undefined
    : n.property.name;
const lookup = (c, n) => {
  for (let s = c.sourceCode.getScope(n); s; s = s.upper)
    if (s.set.has(n.name)) return s.set.get(n.name);
};
const stripNode = (s) => s.replace(/^node:/, "");
const moduleObject = (s) =>
  typeof s?.value === "string" ? { module: stripNode(s.value) } : undefined;
const memberOf = (b, name) =>
  b?.module && b.name === undefined ? { module: b.module, name } : { name };
const defTracers = {
  ImportBinding: (d) => ({
    module: stripNode(d.parent.source.value),
    name:
      d.node.type === "ImportSpecifier"
        ? (d.node.imported.name ?? d.node.imported.value)
        : undefined,
  }),
  Variable: (d, n, next) => {
    const { id, init } = d.node;
    if (id === d.name) return next(init) ?? { name: n.name };
    const p = id.properties?.find(
      ({ type, value }) =>
        type === "Property" && (value.left ?? value) === d.name,
    );
    if (!p) return { name: n.name };
    const { key, computed } = p;
    return memberOf(
      next(init),
      key.type === "Literal" ? key.value : computed ? undefined : key.name,
    );
  },
};
const globalRoots = {
  globalThis: { module: "global" },
  Bun: { module: "bun" },
};
const tracers = {
  Identifier: (n, next, c) => {
    const d = lookup(c, n)?.defs[0];
    return d
      ? (defTracers[d.type]?.(d, n, next) ?? { name: n.name })
      : (globalRoots[n.name] ?? { module: "global", name: n.name });
  },
  MemberExpression: (n, next) => {
    const name = propertyName(n);
    return typeof name === "string"
      ? memberOf(next(n.object), name)
      : undefined;
  },
  CallExpression: (n) =>
    n.callee.type === "Identifier" && n.callee.name === "require"
      ? moduleObject(n.arguments[0])
      : undefined,
  ImportExpression: (n) => moduleObject(n.source),
  AwaitExpression: (n, next) => next(n.argument),
  ChainExpression: (n, next) => next(n.expression),
  SequenceExpression: (n, next) => next(n.expressions.at(-1)),
};
const origin = (c, n, d = 0) => {
  const inner = bare(n);
  return inner && d < 8
    ? tracers[inner.type]?.(inner, (x) => origin(c, x, d + 1), c)
    : undefined;
};
const isTimer = (t, name) =>
  t?.name === name && (t.module === "global" || t.module === "timers");
const executorResolve = (c, n) =>
  c.sourceCode
    .getAncestors(n)
    .findLast(
      (a) =>
        isFunction(a) &&
        a.parent.type === "NewExpression" &&
        a.parent.callee.name === "Promise" &&
        a.parent.arguments[0] === a,
    )?.params[0]?.name;
const noValue = (v) => !v.length || (v.length === 1 && isUndefined(bare(v[0])));
const resolves = ([w, , ...v], r) => {
  const cb = bare(w);
  if (cb?.type === "Identifier") return cb.name === r && noValue(v);
  const call = isFunction(cb) ? onlyCall(cb) : undefined;
  return call?.callee.name === r && noValue(call.arguments);
};
const delays = (c, n) => {
  const r = executorResolve(c, n);
  return r !== undefined && resolves(n.arguments, r);
};
const namesNothing = (w) => {
  const n = bare(w);
  return (
    isUndefined(n) ||
    (n.type === "Literal" && n.value === "") ||
    (n.type === "TemplateLiteral" &&
      !n.expressions.length &&
      !n.quasis[0].value.cooked) ||
    (n.regex !== undefined &&
      new RegExp(n.regex.pattern, n.regex.flags).test("\0"))
  );
};

function commentBlocks(s) {
  const blocks = [];
  for (const c of s.getAllComments()) {
    const b = blocks.at(-1);
    const l = b?.at(-1);
    if (
      l?.type === "Line" &&
      c.type === "Line" &&
      c.loc.start.line === l.loc.end.line + 1
    )
      b.push(c);
    else blocks.push([c]);
  }
  return blocks;
}

const isConstAssertion = (n) =>
  n.typeAnnotation.type === "TSTypeReference" &&
  n.typeAnnotation.typeName.type === "Identifier" &&
  n.typeAnnotation.typeName.name === "const";

function commentAbove(s, n) {
  const c = s.getCommentsBefore(n).at(-1);
  return c?.loc.end.line === n.loc.start.line - 1 ? c : undefined;
}

function castPlacements(s, assertion) {
  const out = [];
  for (let n = assertion; n.parent; n = n.parent) {
    out.push(commentAbove(s, n));
    if (castOwners.has(n.type)) {
      if (
        n.parent.type === "ExportNamedDeclaration" &&
        n.parent.declaration === n
      )
        out.push(commentAbove(s, n.parent));
      break;
    }
    if (n.parent.type === "Program") break;
  }
  return out;
}

function directiveKind(source, comment) {
  const match = candidate.exec(comment.value);
  if (!match?.[1]) return match ? "eslint" : "text";
  const text = comment.value.trimStart();
  const found = directives.find(([form]) => form.test(text));
  return source.lines[comment.loc.start.line - 1].trim() ===
    source.getText(comment).trim() && found?.[1].test(text)
    ? "admitted"
    : "reason";
}

function refusalOf(source, block, placed) {
  const kinds = block.map((comment) => directiveKind(source, comment));
  if (kinds.every((kind) => kind === "text"))
    return labelRefusal(source, block, placed);
  if (kinds.every((kind) => kind === "admitted")) return undefined;
  return refusals[kinds.includes("eslint") ? "eslint" : "reason"];
}

function opensAbove(source, block, placed) {
  const { start } = block[0].loc;
  return (
    source.lines[start.line - 1].slice(0, start.column).trim() === "" &&
    placed.has(block.at(-1))
  );
}

function labelRefusal(source, block, placed) {
  const lines = block.map((comment) => comment.value.trim());
  const [first] = lines;
  const text = lines.join(" ");
  const platform = first.startsWith("Platform:");
  if (
    (commentMarker.test(first) &&
      (!platform || platformForms.some((form) => form.test(text)))) ||
    decisionCitation.test(text) ||
    (safetyJustification.test(first) && opensAbove(source, block, placed))
  )
    return undefined;
  if (platform) return refusals.platform;
  return acceptedDecision.test(text) ? refusals.decision : refusals.comment;
}

export default {
  rules: withRuleDocs({
    "no-comments": rule(
      {
        comment:
          "{{problem}} A comment stays only when it opens with Platform: and names the platform or tool it is about, opens with Interface: (a public contract the types cannot state), cites an accepted decision by its id or ruling date, is a TypeScript, Biome format or Fallow directive alone on its line with a reason in words, or opens with SAFETY: and a justification on its own lines directly above the statement that holds a type cast (as T, not as const). Repair: {{repair}}say this in code (a clearer name, a type, a test title, or a lint rule whose message states the constraint), then delete the comment.",
      },
      (c) => {
        const s = c.sourceCode;
        const p = new Set();
        const add = (n) => {
          if (!isConstAssertion(n))
            for (const x of castPlacements(s, n)) p.add(x);
        };
        return {
          TSAsExpression: add,
          TSTypeAssertion: add,
          "Program:exit"() {
            for (const b of commentBlocks(s)) {
              const data = refusalOf(s, b, p);
              if (data)
                c.report({
                  loc: { start: b[0].loc.start, end: b.at(-1).loc.end },
                  messageId: "comment",
                  data,
                });
            }
          },
        };
      },
    ),
    "no-locale-compare": rule(
      {
        locale:
          "localeCompare and Intl.Collator tie distinct keys and follow the runtime collation. Repair: (a, b) => (a < b ? -1 : a > b ? 1 : 0)",
      },
      (c) => {
        const rep = (node, name) => {
          if (localeNames.has(name)) c.report({ node, messageId: "locale" });
        };
        const k = (n) => {
          if (outermost(c, n)) rep(n, constantText(c, n));
        };
        return {
          "MemberExpression[computed=false]": (n) =>
            rep(n.property, n.property.name),
          "ObjectPattern > Property[computed=false]": (n) =>
            rep(n.key, n.key.name),
          Literal: k,
          TemplateLiteral: k,
          "BinaryExpression[operator='+']": k,
          "CallExpression[callee.property.name='join']": k,
        };
      },
    ),
    "require-to-throw-message": rule(
      {
        bare: `A bare {{name}}() passes whatever is thrown. ${throwRepair}`,
        empty: `{{name}}({{argument}}) names no message, so it passes whatever is thrown. ${throwRepair}`,
      },
      (c) => ({
        "CallExpression > MemberExpression.callee"(n) {
          const name = propertyName(n);
          if (
            !/^toThrow(?:Error)?$/.test(name) ||
            (n.object.type === "MemberExpression" &&
              propertyName(n.object) === "not")
          )
            return;
          const [arg] = n.parent.arguments;
          if (arg && !namesNothing(arg)) return;
          c.report({
            node: n.property,
            messageId: arg ? "empty" : "bare",
            data: { name, argument: arg && c.sourceCode.getText(arg) },
          });
        },
      }),
    ),
    "tests-use-test-folder": rule(
      {
        folder:
          "{{name}}() ignores STATE_TEST_DIR, so a run on a chosen filesystem misses this folder. Repair: make the test folder with testFolder(prefix) from tests/support/test-folder.ts.",
      },
      (c) =>
        c.filename.replaceAll("\\", "/").endsWith(testFolderOwner)
          ? {}
          : {
              CallExpression({ callee }) {
                const name = origin(c, callee)?.name;
                if (folderCalls.has(name))
                  c.report({
                    node:
                      callee.type === "MemberExpression"
                        ? callee.property
                        : callee,
                    messageId: "folder",
                    data: { name },
                  });
              },
            },
    ),
    "tests-no-sleep": rule(
      {
        sleep:
          "{{what}} waits on wall time, so the test passes on a fast machine and fails on a loaded one. Repair: wait on the event the test is about (a ready file, a ledger line, a barrier or the process exit). To bound a wait, race the event against a setTimeout that rejects or aborts.",
      },
      (c) => {
        const rep = (node, what) =>
          c.report({ node, messageId: "sleep", data: { what } });
        const m = "The node:timers/promises module";
        return {
          "MemberExpression, CallExpression > Identifier.callee"(n) {
            const t = origin(c, n);
            if (t?.module === "bun" && bunSleeps.has(t.name))
              rep(n, `Bun.${t.name}`);
          },
          "ImportSpecifier[imported.name='setTimeout']"(n) {
            if (timerPromises.has(n.parent.source.value))
              rep(n, "The node:timers/promises setTimeout");
          },
          "ImportDefaultSpecifier, ImportNamespaceSpecifier"(n) {
            if (timerPromises.has(n.parent.source.value)) rep(n, m);
          },
          "ImportExpression, CallExpression[callee.name='require']"(n) {
            if (origin(c, n)?.module === "timers/promises") rep(n, m);
          },
          CallExpression(n) {
            if (isTimer(origin(c, n.callee), "setTimeout") && delays(c, n))
              rep(n, "A promise that setTimeout only resolves");
          },
        };
      },
    ),
    "no-loose-source-with-subjects": rule(
      {
        looseSource:
          "Source file {{name}} sits loose in src/ alongside subject folders. Repair: move it into a subject folder (src/<subject>/) or src/shared/; only src/cli.ts, src/commands.ts and src/front-door-commands.ts stay at src/ root once subject folders exist.",
      },
      (c) => {
        if (c.filename[0] === "<") return {};
        const dir = dirname(c.filename);
        const name = basename(c.filename);
        if (
          resolve(dir) !== resolve(c.cwd, "src") ||
          entrySourceFiles.has(name) ||
          !readdirSync(dir, { withFileTypes: true }).some(
            (e) => e.isDirectory() && e.name[0] !== ".",
          )
        )
          return {};
        return {
          Program: (node) =>
            c.report({ node, messageId: "looseSource", data: { name } }),
        };
      },
    ),
  }),
};
