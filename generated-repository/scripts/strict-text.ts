import { createRequire } from "node:module";
import type {
  RootedFacts,
  RootedFileResult,
  RootedRefusal,
} from "agent-cli-kernel/rooted-file";

type RootedFileModule = {
  readonly readRootedFile: (
    root: string,
    path: string,
    limitBytes: number,
  ) => RootedFileResult;
};

let rootedFileModule: RootedFileModule | undefined;

function loadRootedFile(): RootedFileModule["readRootedFile"] {
  if (rootedFileModule === undefined) {
    const require = createRequire(import.meta.url);
    rootedFileModule =
      require("agent-cli-kernel/rooted-file") as RootedFileModule;
  }
  return rootedFileModule.readRootedFile;
}

export type StrictDecodeResult =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "not-utf8"; readonly cause: TypeError };

export type StrictEncodeResult =
  | { readonly kind: "ok"; readonly bytes: Uint8Array }
  | { readonly kind: "not-well-formed" };

export type RootedTextRefusal =
  | RootedRefusal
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
