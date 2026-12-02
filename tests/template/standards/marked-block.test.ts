import { expect, test } from "bun:test";
import {
  markedBlockOf,
  markedBlockProblems,
  markedBlockRecord,
  replaceMarkedBlock,
} from "../../../scripts/marked-block.ts";

const name = "fixture-owner-block";
const begin = `<!-- BEGIN:${name} -->`;
const end = `<!-- END:${name} -->`;
const blockOf = (body: string) => `${begin}\n${body}\n${end}`;
const fileOf = (before: string, body: string, after: string) =>
  `${before}\n${blockOf(body)}\n${after}\n`;
const repair = "Repair: restore the block; put repository rules outside it.";

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function words(next: () => number): string {
  const pieces = ["rule", "# head", "- item", "", "<!-- note -->", "text 7"];
  return Array.from(
    { length: 1 + Math.floor(next() * 6) },
    () => pieces[Math.floor(next() * pieces.length)] ?? "",
  ).join("\n");
}

test("MB.a the block is read from whole-line markers and hashed", () => {
  const text = fileOf("owner text", "rule one", "more owner text");
  expect(markedBlockOf(text, name)).toBe(blockOf("rule one"));
  expect(
    markedBlockProblems(text, name, markedBlockRecord(blockOf("rule one"))),
  ).toEqual([]);
});

test("MB.b a hand edit inside the block is refused with its Repair", () => {
  const recorded = markedBlockRecord(blockOf("rule one"));
  const edited = fileOf("owner text", "rule one, edited", "");
  expect(markedBlockProblems(edited, name, recorded)).toEqual([
    `The ${name} block differs from the block recorded for it. ${repair}`,
  ]);
});

test("MB.c an edit outside the block passes", () => {
  const recorded = markedBlockRecord(blockOf("rule one"));
  expect(
    markedBlockProblems(
      fileOf("changed head", "rule one", "new tail"),
      name,
      recorded,
    ),
  ).toEqual([]);
});

test.each([
  ["no begin marker", `x\nrule\n${end}\n`],
  ["no end marker", `x\n${begin}\nrule\n`],
  ["an end before its begin", `${end}\n${begin}\n`],
  ["two blocks", `${blockOf("a")}\n${blockOf("b")}\n`],
  ["an end marker with other text", `${begin}\nrule\n${end} extra\n`],
  ["a marker inside a line", `see ${begin} and\nrule\n${end}\n`],
])("MB.d %s is refused", (_kind, text) => {
  const problems = markedBlockProblems(text, name, "0".repeat(64));
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain(`${name}`);
  expect(problems[0]).toMatch(/exactly one whole line|ends before it begins/);
  expect(problems[0]).toContain("Repair:");
});

test("MB.e a rewrite changes only the block and returns the whole file", () => {
  const text = fileOf("owner text", "rule one", "more owner text");
  const next = blockOf("rule two");
  expect(replaceMarkedBlock(text, name, next)).toBe(
    fileOf("owner text", "rule two", "more owner text"),
  );
});

test("MB.f a rewrite with markers of another name is refused", () => {
  const text = fileOf("a", "b", "c");
  expect(() =>
    replaceMarkedBlock(
      text,
      name,
      "<!-- BEGIN:other -->\nx\n<!-- END:other -->",
    ),
  ).toThrow(`Repair: pass the whole block, from ${begin} to ${end}.`);
});

test("MB.g generated files: text outside never changes the block, and any inner change is refused", () => {
  const next = random(7);
  for (let round = 0; round < 60; round += 1) {
    const body = words(next);
    const recorded = markedBlockRecord(blockOf(body));
    const original = fileOf(words(next), body, words(next));
    expect(markedBlockOf(original, name)).toBe(blockOf(body));
    expect(markedBlockProblems(original, name, recorded)).toEqual([]);
    const moved = replaceMarkedBlock(original, name, blockOf(body));
    expect(moved).toBe(original);
    const outside = fileOf(words(next), body, words(next));
    expect(markedBlockProblems(outside, name, recorded)).toEqual([]);
    const changed = fileOf("same", `${body}\nx`, "same");
    expect(markedBlockProblems(changed, name, recorded)).toHaveLength(1);
  }
});

test("MB.h a CRLF file has its block read, checked and rewritten by whole-line markers", () => {
  const crlf = (text: string) => text.replaceAll("\n", "\r\n");
  const text = crlf(fileOf("owner text", "rule one", "more owner text"));
  const recorded = markedBlockRecord(blockOf("rule one"));
  expect(markedBlockOf(text, name)).toBe(blockOf("rule one"));
  expect(markedBlockProblems(text, name, recorded)).toEqual([]);
  expect(
    markedBlockProblems(text.replace("rule one", "rule two"), name, recorded),
  ).toEqual([
    `The ${name} block differs from the block recorded for it. ${repair}`,
  ]);
  const rewritten = replaceMarkedBlock(text, name, blockOf("rule two"));
  expect(markedBlockOf(rewritten, name)).toBe(blockOf("rule two"));
  expect(rewritten.startsWith("owner text\r\n")).toBe(true);
  expect(replaceMarkedBlock(text, name, crlf(blockOf("rule two")))).toContain(
    "rule two",
  );
});
