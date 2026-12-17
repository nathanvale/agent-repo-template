import { expect, test } from "bun:test";
import { posix } from "node:path";
import {
  duplicateTermProblems,
  glossaryContractProblems,
} from "../../../scripts/glossary-map.ts";
import { hitsIn, readGlossary } from "../../../scripts/glossary.ts";

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function pick<T>(next: () => number, items: readonly T[]): T {
  return items[Math.floor(next() * items.length)] as T;
}

const headings = ["Alpha part", "Beta part", "Gamma part", "Delta part"];
const folders = ["src/a", "src/b", "packages/c", "packages/d/inner"];
const entry = (name: string, body: string) => `**${name}**:\n${body}\n`;

type Generated = {
  readonly glossaries: { path: string; text: string }[];
  readonly owned: Map<string, string>;
};

function generated(next: () => number): Generated {
  const glossaries = folders
    .slice(0, 2 + Math.floor(next() * 3))
    .map((folder) => ({
      path: `${folder}/GLOSSARY.md`,
      text: "# Glossary\n\n",
    }));
  const owned = new Map<string, string>();
  for (const name of headings) {
    const owner = pick(next, glossaries);
    owned.set(name, owner.path);
    owner.text += `${entry(name, "The owner's definition.")}\n`;
    for (const other of glossaries)
      if (other !== owner && next() < 0.6)
        other.text += `${entry(name, `Scoped here. See [${name}](${posix.relative(posix.dirname(other.path), owner.path)}).`)}\n`;
  }
  return { glossaries, owned };
}

test("GC.a for any arrangement of one owner and pointers to it, no heading is refused", () => {
  const next = random(11);
  for (let round = 0; round < 60; round += 1)
    expect(duplicateTermProblems(generated(next).glossaries)).toEqual([]);
});

test("GC.b a second owner for any heading is refused once, naming the heading and both glossaries", () => {
  const next = random(23);
  for (let round = 0; round < 60; round += 1) {
    const { glossaries, owned } = generated(next);
    const name = pick(next, headings);
    const owner = owned.get(name);
    const rival = glossaries.find(
      ({ path, text }) => path !== owner && !text.includes(`**${name}**`),
    );
    if (rival === undefined) continue;
    rival.text += `${entry(name, "A rival definition with no link.")}\n`;
    const problems = duplicateTermProblems(glossaries).filter((problem) =>
      problem.startsWith(`"${name}" is defined in both `),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(owner);
    expect(problems[0]).toContain(rival.path);
  }
});

test("GC.c an Avoid word applies to a path exactly when the path is under the glossary's folder or the glossary is the root", () => {
  const next = random(37);
  for (let round = 0; round < 80; round += 1) {
    const folder = pick(next, folders);
    const scoped = readGlossary(
      `**Scoped term**:\nA word.\n_Avoid_: reclaim\n`,
      `${folder}/GLOSSARY.md`,
    );
    const root = readGlossary(`**Root term**:\nA word.\n_Avoid_: reclaim\n`);
    const under = `${pick(next, [folder, `${folder}/deeper`])}/reclaim-notes.md`;
    const outside = `${pick(next, ["docs", "src/z", "packages/e"])}/reclaim-notes.md`;
    expect(hitsIn(under, scoped)).toHaveLength(1);
    expect(hitsIn(outside, scoped)).toEqual([]);
    expect(hitsIn(outside, root)).toHaveLength(1);
  }
});

test("GC.d the nearest glossary and the root judge a path, and a farther context glossary does not", () => {
  const both = (source: string, word: string) =>
    readGlossary(`**Term ${word}**:\nA word.\n_Avoid_: ${word}\n`, source);
  const merged = {
    terms: [
      ...both("GLOSSARY.md", "rootword").terms,
      ...both("packages/c/GLOSSARY.md", "outerword").terms,
      ...both("packages/c/inner/GLOSSARY.md", "innerword").terms,
    ],
    qualify: [],
    qualifyTerms: new Map(),
    avoidTerms: new Map(),
  };
  const words = (path: string) => hitsIn(path, merged).map(({ word }) => word);
  expect(words("packages/c/inner/outerword.ts")).toEqual([]);
  expect(words("packages/c/inner/innerword.ts")).toEqual(["innerword"]);
  expect(words("packages/c/outerword.ts")).toEqual(["outerword"]);
  expect(words("packages/c/inner/rootword.ts")).toEqual(["rootword"]);
});

test("GC.e a map with no table row and no glossary passes the contract with nothing to judge", () => {
  expect(glossaryContractProblems("# Map\n", [], [])).toEqual([]);
});

test("GC.f a heading parses only in the shared **Term**: layout, so a bullet heading is not read", () => {
  expect(readGlossary("- **Term**: a definition on one line\n").terms).toEqual(
    [],
  );
  expect(
    readGlossary("**Term**:\nA definition.\n").terms.map(({ name }) => name),
  ).toEqual(["Term"]);
});
