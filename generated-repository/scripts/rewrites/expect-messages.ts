import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";

export interface ExpectMessageRewrite {
  readonly file: string;
  readonly line: number;
  readonly message: string;
}

export interface ExpectMessageLeftover {
  readonly file: string;
  readonly line: number;
  readonly reason: string;
}

export interface ExpectMessagePlan {
  readonly rewritten: readonly ExpectMessageRewrite[];
  readonly leftovers: readonly ExpectMessageLeftover[];
  readonly texts: ReadonlyMap<string, string>;
}

const exitFields = new Set(["exitCode", "code"]);
const skippedFolders = new Set(["node_modules", "dist", "coverage"]);
const textBuffers = new Set(["Buffer"]);

type Choice =
  | { readonly kind: "message"; readonly message: string }
  | { readonly kind: "leftover"; readonly reason: string };

const leftover = (reason: string): Choice => ({ kind: "leftover", reason });
const message = (text: string): Choice => ({ kind: "message", message: text });

function unwrap(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isTypeAssertionExpression(node)
    ? unwrap(node.expression)
    : node;
}

function fieldName(node: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isElementAccessExpression(node) &&
    ts.isStringLiteralLike(node.argumentExpression)
    ? node.argumentExpression.text
    : undefined;
}

function isPlainPath(node: ts.Expression): boolean {
  if (ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ThisKeyword)
    return true;
  if (ts.isPropertyAccessExpression(node) || ts.isNonNullExpression(node))
    return isPlainPath(node.expression);
  if (ts.isParenthesizedExpression(node)) return isPlainPath(node.expression);
  return (
    ts.isElementAccessExpression(node) &&
    ts.isLiteralExpression(node.argumentExpression) &&
    isPlainPath(node.expression)
  );
}

function isConstantMessage(node: ts.Expression): boolean {
  const inner = unwrap(node);
  return (
    ts.isStringLiteral(inner) ||
    ts.isNoSubstitutionTemplateLiteral(inner) ||
    (ts.isIdentifier(inner) && inner.text === "undefined") ||
    ts.isVoidExpression(inner)
  );
}

function isText(type: ts.Type): boolean {
  const parts = type.isUnion() ? type.types : [type];
  return parts.every((part) => (part.flags & ts.TypeFlags.StringLike) !== 0);
}

function isTextBuffer(type: ts.Type): boolean {
  const name = type.getSymbol()?.getName();
  return name !== undefined && textBuffers.has(name);
}

function chooseMessage(
  checker: ts.TypeChecker,
  subject: ts.Expression,
  optional: boolean,
): Choice {
  const owner = checker.getNonNullableType(checker.getTypeAtLocation(subject));
  const path = `${subject.getText()}${optional ? "?." : "."}`;
  const stderr = checker.getPropertyOfType(owner, "stderr");
  if (stderr !== undefined) {
    const type = checker.getTypeOfSymbolAtLocation(stderr, subject);
    const present = checker.getNonNullableType(type);
    const nullable = optional || present !== type;
    if (isText(present)) return message(`${path}stderr`);
    if (isTextBuffer(present))
      return message(`${path}stderr${nullable ? "?." : "."}toString()`);
    return leftover(`stderr is ${checker.typeToString(present)}, not text`);
  }
  const errorText = checker.getPropertyOfType(owner, "message");
  if (
    errorText !== undefined &&
    isText(checker.getTypeOfSymbolAtLocation(errorText, subject))
  )
    return message(`${path}message`);
  return leftover(
    `${checker.typeToString(owner)} has no stderr or message text`,
  );
}

const oneLine = (text: string) => text.replace(/\s+/g, " ");

function isExpectCall(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "expect"
  );
}

interface Found {
  readonly at: number;
  readonly line: number;
  readonly choice: Choice;
}

function examine(
  checker: ts.TypeChecker,
  call: ts.CallExpression,
): Found | undefined {
  const [first, second] = call.arguments;
  if (first === undefined) return undefined;
  const field = unwrap(first);
  const name = fieldName(field);
  if (
    name === undefined ||
    !exitFields.has(name) ||
    !(
      ts.isPropertyAccessExpression(field) ||
      ts.isElementAccessExpression(field)
    )
  )
    return undefined;
  const source = call.getSourceFile();
  const line = source.getLineAndCharacterOfPosition(call.getStart()).line + 1;
  const at = first.getEnd();
  if (second !== undefined)
    return isConstantMessage(second)
      ? { at, line, choice: leftover("the message is a constant") }
      : undefined;
  const subject = field.expression;
  if (!isPlainPath(subject))
    return {
      at,
      line,
      choice: leftover(
        `${oneLine(subject.getText())} is not a plain name, so naming it twice would run it twice`,
      ),
    };
  return {
    at,
    line,
    choice: chooseMessage(
      checker,
      subject,
      field.questionDotToken !== undefined,
    ),
  };
}

function findAll(checker: ts.TypeChecker, source: ts.SourceFile): Found[] {
  const found: Found[] = [];
  const visit = (node: ts.Node): void => {
    if (isExpectCall(node)) {
      const item = examine(checker, node);
      if (item !== undefined) found.push(item);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function collect(root: string, path: string, files: string[]): void {
  const full = resolve(root, path);
  if (!existsSync(full))
    throw new Error(
      `${path} does not exist. Repair: pass a file or folder inside this repository, such as tests.`,
    );
  if (statSync(full).isFile()) {
    if (full.endsWith(".ts")) files.push(full);
    return;
  }
  for (const entry of readdirSync(full, { withFileTypes: true }))
    if (!entry.name.startsWith(".") && !skippedFolders.has(entry.name))
      collect(root, join(path, entry.name), files);
}

function compilerOptions(root: string): ts.CompilerOptions {
  const configFile = join(root, "tsconfig.json");
  if (!existsSync(configFile)) return { strict: true, noEmit: true };
  const read = ts.readConfigFile(configFile, (file) => ts.sys.readFile(file));
  return ts.parseJsonConfigFileContent(read.config, ts.sys, root).options;
}

export function planExpectMessages(
  root: string,
  paths: readonly string[],
): ExpectMessagePlan {
  const files: string[] = [];
  for (const path of paths) collect(root, path, files);
  const program = ts.createProgram(files, compilerOptions(root));
  const checker = program.getTypeChecker();
  const rewritten: ExpectMessageRewrite[] = [];
  const leftovers: ExpectMessageLeftover[] = [];
  const texts = new Map<string, string>();
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (source === undefined) continue;
    const name = relative(root, file);
    let text = source.text;
    const found = findAll(checker, source);
    for (const { at, choice } of found.toReversed())
      if (choice.kind === "message")
        text = `${text.slice(0, at)}, ${choice.message}${text.slice(at)}`;
    for (const { line, choice } of found)
      if (choice.kind === "message")
        rewritten.push({ file: name, line, message: choice.message });
      else leftovers.push({ file: name, line, reason: choice.reason });
    if (text !== source.text) texts.set(file, text);
  }
  return { rewritten, leftovers, texts };
}

const plural = (count: number, word: string) =>
  `${String(count)} ${word}${count === 1 ? "" : "s"}`;

export function rewriteExpectMessages(
  argv: readonly string[],
  root: string,
): { readonly stdout: string; readonly stderr: string; readonly code: number } {
  try {
    const plan = planExpectMessages(root, argv.length > 0 ? argv : ["tests"]);
    for (const [file, text] of plan.texts) writeFileSync(file, text);
    const stdout = plan.leftovers
      .map(({ file, line, reason }) => `${file}:${String(line)} ${reason}\n`)
      .join("");
    const stderr = `Rewrote ${plural(plan.rewritten.length, "expect")} in ${plural(plan.texts.size, "file")}; ${String(plan.leftovers.length)} left for a person to fix.\n`;
    return { stdout, stderr, code: plan.leftovers.length > 0 ? 1 : 0 };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { stdout: "", stderr: `${reason}\n`, code: 2 };
  }
}

if (import.meta.main) {
  const result = rewriteExpectMessages(process.argv.slice(2), process.cwd());
  process.stdout.write(result.stdout);
  process.stderr.write(result.stderr);
  process.exitCode = result.code;
}
