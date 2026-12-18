import { expect, test } from "bun:test";
import {
  parseStrictJson,
  parseStrictJsonText,
  type StrictJsonResult,
} from "../../../scripts/strict-text.ts";

const bom = [0xef, 0xbb, 0xbf];
const braces = [0x7b, 0x7d];

test("parseStrictJson drops one leading byte-order mark, as Response.json() does", async () => {
  const bytes = new Uint8Array([...bom, ...braces]);
  const fromResponse: unknown = await new Response(bytes).json();
  expect(fromResponse).toEqual({});
  expect(parseStrictJson(bytes)).toEqual({ kind: "ok", value: fromResponse });
  expect(parseStrictJson(new Uint8Array(braces))).toEqual({
    kind: "ok",
    value: {},
  });
});

test("parseStrictJson refuses a second byte-order mark, as Response.json() does", async () => {
  const bytes = new Uint8Array([...bom, ...bom, ...braces]);
  const refused: unknown = await new Response(bytes).json().then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(refused).toBeInstanceOf(SyntaxError);
  const result: StrictJsonResult = parseStrictJson(bytes);
  expect(result.kind).toBe("not-json");
  if (result.kind === "not-json")
    expect(result.cause).toBeInstanceOf(SyntaxError);
});

test("parseStrictJson returns not-utf8 on invalid bytes instead of replacing them", () => {
  const result = parseStrictJson(new Uint8Array([0x22, 0xff, 0x22]));
  expect(result.kind).toBe("not-utf8");
  if (result.kind === "not-utf8")
    expect(result.cause).toBeInstanceOf(TypeError);
});

test("parseStrictJson returns not-json on malformed JSON", () => {
  const result = parseStrictJson(new TextEncoder().encode("{"));
  expect(result.kind).toBe("not-json");
  if (result.kind === "not-json")
    expect(result.cause).toBeInstanceOf(SyntaxError);
});

test("parseStrictJsonText drops one leading byte-order mark from decoded text and refuses a second", () => {
  expect(parseStrictJsonText("\uFEFF{}")).toEqual({ kind: "ok", value: {} });
  const twice = parseStrictJsonText("\uFEFF\uFEFF{}");
  expect(twice.kind).toBe("not-json");
  if (twice.kind === "not-json")
    expect(twice.cause).toBeInstanceOf(SyntaxError);
});
