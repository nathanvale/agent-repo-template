import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  nameProblems,
  newNameProblems,
  readGlossary,
  readRecordedHits,
  recordedHitsFile,
  trackedNames,
} from "../../../scripts/glossary.ts";

const root = join(import.meta.dir, "../../..");

const fixture = readGlossary(`# Fixture glossary

**Recorded hit**:
A violation listed so that its check passes.
_Avoid_: known hit, allowlist

**Layout**:
One package or many.
_Avoid_: variant

_Qualify_: host, proof
`);

test("every tracked name uses glossary words, apart from its recorded hits", () => {
  const glossary = readGlossary(
    readFileSync(join(root, "GLOSSARY.md"), "utf8"),
  );
  const recorded = readRecordedHits(
    readFileSync(join(root, recordedHitsFile), "utf8"),
  );
  expect(nameProblems(trackedNames(root), glossary, recorded)).toEqual([]);
});

test("a folder and the files under it are each judged by their own name", () => {
  const names = trackedNames(root);
  expect(
    [
      "tests",
      "tests/template/standards",
      "tests/template/standards/standards.test.ts",
    ].filter((name) => !names.includes(name)),
  ).toEqual([]);
});

test("names that use only glossary words have no problem", () => {
  expect(
    nameProblems(
      ["src", "src/test-host-lint.ts", "docs/test-proof.md", "tests/known.ts"],
      fixture,
      [],
    ),
  ).toEqual([]);
});

const avoidDocs =
  "https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#avoid-word";
const qualifyDocs =
  "https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#qualify-word";
const staleHitDocs =
  "https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#stale-recorded-hit";

test.each([
  ["a file", "tests/known-hits.json", "known hit", "Recorded hit"],
  ["a folder", "src/allowlist", "allowlist", "Recorded hit"],
  ["a camel-case file", "src/layoutVariants.ts", "variant", "Layout"],
])(
  "NM.a %s named with an Avoid word is a new hit",
  (_kind, path, word, term) => {
    expect(Array.from(nameProblems([path], fixture, []), String)).toEqual([
      `${path} uses "${word}", which GLOSSARY.md lists under Avoid for "${term}". Repair: Look in the glossary first; rename it with "${term}". (${avoidDocs})`,
    ]);
  },
);

test.each([
  ["a bare folder", "hosts"],
  ["a bare file", "docs/PROOF.md"],
  ["a bare test file", "tests/host.test.ts"],
])("NM.b %s that uses a qualify word alone is a new hit", (_kind, path) => {
  const word = path.toLowerCase().includes("host") ? "host" : "proof";
  expect(Array.from(nameProblems([path], fixture, []), String)).toEqual([
    `${path} uses "${word}" with no qualifier. Repair: Look in the glossary first; add a word that says which ${word} it is. (${qualifyDocs})`,
  ]);
});

const withNotes = readGlossary(`# Fixture glossary

**Layout**:
One package or many.
_Avoid_: floor plan; shape, form (for a layout), reader (unqualified; a note, with a comma), variant
`);

test("a word that a note covers is left to the reviewer", () => {
  expect(
    nameProblems(
      [
        "src/shape.ts",
        "src/form-notes.ts",
        "src/reader.ts",
        "docs/with-a-comma.md",
        "docs/for-a-layout.md",
      ],
      withNotes,
      [],
    ),
  ).toEqual([]);
});

test.each([
  ["before a semicolon", "src/floor-plan.ts", "floor plan"],
  ["after the last note", "tests/variant.test.ts", "variant"],
])(
  "NM.d %s, an Avoid word with no note after it is a new hit",
  (_place, path, word) => {
    expect(Array.from(nameProblems([path], withNotes, []), String)).toEqual([
      `${path} uses "${word}", which GLOSSARY.md lists under Avoid for "Layout". Repair: Look in the glossary first; rename it with "Layout". (${avoidDocs})`,
    ]);
  },
);

test.each([
  ["that never closes", "shape (for a layout, form"],
  ["inside another", "shape (for a layout (of packages)), form"],
  ["that never opened", "shape for a layout), form"],
  [
    "that never closes before a blank line",
    "kernel (the kernel is the CLI core this\npackage is built on\n\n**Other**:\nAnother term.",
  ],
  [
    "that never closes before the next term",
    "kernel (the kernel is the CLI core this\n**Other**:\nAnother term.",
  ],
])("NM.e an Avoid line with a parenthesis %s is refused", (_kind, list) => {
  expect(() =>
    readGlossary(`**Layout**:\nOne package or many.\n_Avoid_: ${list}\n`),
  ).toThrow(
    'GLOSSARY.md: the Avoid line for "Layout" has a parenthesis with no partner, so the words its note covers cannot be told. Repair: close each note, and put no note inside another.',
  );
});

test("a wrapped Avoid note is parsed as one note without treating note words as avoided", () => {
  const wrapped = readGlossary(`# Fixture glossary

**Wiki core**:
The shared core.
_Avoid_: engine, framework, library; kernel (the kernel is the CLI core this
package is built on), widget

_Qualify_: kernel
`);
  expect(wrapped.terms[0]?.avoid).toEqual([
    "engine",
    "framework",
    "library",
    "widget",
  ]);
  expect(wrapped.qualifyTerms.get("kernel")).toEqual(["Wiki core"]);
  expect(
    nameProblems(
      ["src/package.ts", "src/built.ts", "src/cli-kernel.ts"],
      wrapped,
      [],
    ),
  ).toEqual([]);
  expect(
    Array.from(
      nameProblems(["src/engine.ts", "src/widget.ts"], wrapped, []),
      String,
    ),
  ).toEqual([
    `src/engine.ts uses "engine", which GLOSSARY.md lists under Avoid for "Wiki core". Repair: Look in the glossary first; rename it with "Wiki core". (${avoidDocs})`,
    `src/widget.ts uses "widget", which GLOSSARY.md lists under Avoid for "Wiki core". Repair: Look in the glossary first; rename it with "Wiki core". (${avoidDocs})`,
  ]);
});

test("a recorded hit admits its name and no other", () => {
  const recorded = [{ path: "hosts", word: "host", reason: "fixture" }];
  expect(nameProblems(["hosts"], fixture, recorded)).toEqual([]);
  expect(
    Array.from(nameProblems(["hosts", "src/hosts"], fixture, recorded), String),
  ).toEqual([
    `src/hosts uses "host" with no qualifier. Repair: Look in the glossary first; add a word that says which host it is. (${qualifyDocs})`,
  ]);
});

test.each([
  ["whose path is gone", ["src"]],
  ["whose name no longer uses the word", ["src", "src/test-hosts"]],
])("NM.c a recorded hit %s fails", (_kind, paths) => {
  const recorded = [
    { path: "src/test-hosts", word: "host", reason: "fixture" },
  ];
  expect(Array.from(nameProblems(paths, fixture, recorded), String)).toEqual([
    `${recordedHitsFile} records "host" in src/test-hosts, which no longer occurs. Repair: remove the recorded hit. (${staleHitDocs})`,
  ]);
});

test("new name problems leave a stale recorded hit to the tracked names check", () => {
  const recorded = [
    { path: "src/test-hosts", word: "host", reason: "fixture" },
  ];
  expect(
    Array.from(newNameProblems(["src", "hosts"], fixture, recorded), String),
  ).toEqual([
    `hosts uses "host" with no qualifier. Repair: Look in the glossary first; add a word that says which host it is. (${qualifyDocs})`,
  ]);
});

test("a recorded hit without a reason is refused", () => {
  expect(() =>
    readRecordedHits(
      JSON.stringify({ hits: [{ path: "hosts", word: "host" }] }),
    ),
  ).toThrow(
    `${recordedHitsFile}: hits[0] needs a non-empty path, word and reason. Repair: write each one as a non-empty string.`,
  );
});

test("an Avoid acronym matches PascalCase identifiers that lead with the acronym", () => {
  const acronymGlossary = readGlossary(`# Fixture glossary

**Interface**:
The contract callers use.
_Avoid_: API, HTTP, CLI
`);
  for (const [acronym, suffix] of [
    ["API", "Connector"],
    ["HTTP", "Client"],
    ["CLI", "Runner"],
  ] as const) {
    const path = `src/${acronym}${suffix}.ts`;
    expect(
      Array.from(nameProblems([path], acronymGlossary, []), String),
    ).toEqual([
      `${path} uses "${acronym}", which GLOSSARY.md lists under Avoid for "Interface". Repair: Look in the glossary first; rename it with "Interface". (${avoidDocs})`,
    ]);
  }
  expect(
    nameProblems(
      ["src/rapidConnector.ts", "src/eclipse.ts"],
      acronymGlossary,
      [],
    ),
  ).toEqual([]);
});

test.each(["---", "...", "???", "\u2014", "!!!"])(
  "an Avoid entry %j with no ASCII letters or digits is refused as unreadable",
  (entry) => {
    expect(() =>
      readGlossary(`**Layout**:\nOne package or many.\n_Avoid_: ${entry}\n`),
    ).toThrow(
      `GLOSSARY.md: the Avoid line for "Layout" has unreadable entry "${entry}" with no ASCII letters or digits. Repair:`,
    );
  },
);
