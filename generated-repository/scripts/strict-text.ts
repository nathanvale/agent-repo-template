import { createRequire } from "node:module";

export type StrictDecodeResult =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "not-utf8"; readonly cause: TypeError };

export type StrictEncodeResult =
  | { readonly kind: "ok"; readonly bytes: Uint8Array }
  | { readonly kind: "not-well-formed" };

type RootedFacts = {
  readonly dev: number;
  readonly ino: number;
  readonly uid: number;
  readonly gid: number;
  readonly mode: number;
  readonly size: number;
  readonly mtimeMs: number;
};

type RootedRefusalReason =
  | "parent-step"
  | "outside-root"
  | "symbolic-link"
  | "linked-folder"
  | "hard-link"
  | "not-regular"
  | "over-limit";

type RootedFileRefusal = {
  readonly kind: "refused";
  readonly path: string;
  readonly message: string;
  readonly reason: RootedRefusalReason;
};

type RootedFileResult =
  | {
      readonly kind: "read";
      readonly bytes: Uint8Array;
      readonly facts: RootedFacts;
    }
  | { readonly kind: "missing" }
  | RootedFileRefusal;

export type RootedTextRefusal =
  | RootedFileRefusal
  | {
      readonly kind: "refused";
      readonly path: string;
      readonly reason: "not-utf8";
      readonly message: string;
      readonly cause: TypeError;
    };

export type RootedTextResult =
  | {
      readonly kind: "read";
      readonly text: string;
      readonly facts: RootedFacts;
    }
  | { readonly kind: "missing" }
  | RootedTextRefusal;

export const strictUtf8Decoder = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});

const utf8Encoder = new TextEncoder();

function parseRefusalReason(value: unknown): RootedRefusalReason | undefined {
  switch (value) {
    case "parent-step":
    case "outside-root":
    case "symbolic-link":
    case "linked-folder":
    case "hard-link":
    case "not-regular":
    case "over-limit":
      return value;
    default:
      return undefined;
  }
}

function parseRootedFacts(value: unknown): RootedFacts | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  return {
    dev: Number(Reflect.get(value, "dev")),
    ino: Number(Reflect.get(value, "ino")),
    uid: Number(Reflect.get(value, "uid")),
    gid: Number(Reflect.get(value, "gid")),
    mode: Number(Reflect.get(value, "mode")),
    size: Number(Reflect.get(value, "size")),
    mtimeMs: Number(Reflect.get(value, "mtimeMs")),
  };
}

function parseRootedFileResult(result: unknown): RootedFileResult {
  if (typeof result !== "object" || result === null) {
    throw new Error("readRootedFile returned a non-object result.");
  }
  const kind: unknown = Reflect.get(result, "kind");
  if (kind === "missing") return { kind: "missing" };
  if (kind === "read") {
    const bytes: unknown = Reflect.get(result, "bytes");
    const facts = parseRootedFacts(Reflect.get(result, "facts"));
    if (bytes instanceof Uint8Array && facts !== undefined) {
      return { kind: "read", bytes, facts };
    }
  }
  if (kind === "refused") {
    const reason = parseRefusalReason(Reflect.get(result, "reason"));
    const refusalPath: unknown = Reflect.get(result, "path");
    const message: unknown = Reflect.get(result, "message");
    if (
      reason !== undefined &&
      typeof refusalPath === "string" &&
      typeof message === "string"
    ) {
      return { kind: "refused", path: refusalPath, reason, message };
    }
  }
  throw new Error("readRootedFile returned an unexpected result shape.");
}

let cachedReadRootedFile:
  | ((root: string, path: string, limitBytes: number) => RootedFileResult)
  | undefined;

function loadRootedFile(): (
  root: string,
  path: string,
  limitBytes: number,
) => RootedFileResult {
  if (cachedReadRootedFile !== undefined) return cachedReadRootedFile;
  const loaded: unknown = createRequire(import.meta.url)(
    "agent-cli-kernel/rooted-file",
  );
  const fn: unknown =
    typeof loaded === "object" &&
    loaded !== null &&
    Object.hasOwn(loaded, "readRootedFile")
      ? Reflect.get(loaded, "readRootedFile")
      : undefined;
  if (typeof fn !== "function") {
    throw new Error(
      "agent-cli-kernel/rooted-file does not export readRootedFile.",
    );
  }
  cachedReadRootedFile = (root, path, limitBytes) =>
    parseRootedFileResult(
      Reflect.apply(fn, undefined, [root, path, limitBytes]),
    );
  return cachedReadRootedFile;
}

export function decodeStrict(bytes: Uint8Array): StrictDecodeResult {
  try {
    return { kind: "ok", text: strictUtf8Decoder.decode(bytes) };
  } catch (error) {
    if (error instanceof TypeError) {
      return { kind: "not-utf8", cause: error };
    }
    throw error;
  }
}

export type StrictJsonResult =
  | { readonly kind: "ok"; readonly value: unknown }
  | { readonly kind: "not-utf8"; readonly cause: TypeError }
  | { readonly kind: "not-json"; readonly cause: SyntaxError };

export function parseStrictJson(bytes: Uint8Array): StrictJsonResult {
  const decoded = decodeStrict(bytes);
  if (decoded.kind === "not-utf8") return decoded;
  return parseStrictJsonText(decoded.text);
}

export function parseStrictJsonText(
  text: string,
): Exclude<StrictJsonResult, { readonly kind: "not-utf8" }> {
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  try {
    const value: unknown = JSON.parse(body);
    return { kind: "ok", value };
  } catch (error) {
    if (error instanceof SyntaxError) return { kind: "not-json", cause: error };
    throw error;
  }
}

export function encodeStrict(text: string): StrictEncodeResult {
  if (!text.isWellFormed()) {
    return { kind: "not-well-formed" };
  }
  return { kind: "ok", bytes: utf8Encoder.encode(text) };
}

export function readRootedText(
  root: string,
  path: string,
  limitBytes: number,
): RootedTextResult {
  const read = loadRootedFile()(root, path, limitBytes);
  if (read.kind !== "read") return read;
  const decoded = decodeStrict(read.bytes);
  if (decoded.kind === "not-utf8") {
    return {
      kind: "refused",
      path,
      reason: "not-utf8",
      message: `${path} is not valid UTF-8 text. Repair: fix or replace ${path} with valid UTF-8 text, then rerun.`,
      cause: decoded.cause,
    };
  }
  return { kind: "read", text: decoded.text, facts: read.facts };
}
