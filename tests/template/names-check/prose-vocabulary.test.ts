import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  nameUsesWord,
  nearestFolder,
  readGlossary,
  recordedHitsFile,
  recordedUnusedTermsFile,
  trackedFiles,
} from "../../../scripts/glossary.ts";
import {
  proseProblemsIn,
  workingProseFiles,
} from "../../../scripts/prose-gate.ts";
import {
  readPublicSurface,
  publicSurfaceFile,
} from "../../../scripts/public-surface.ts";
import {
  readRecordedProseHits,
  readRepositoryGlossary,
  recordedProseHitsFile,
} from "../../../scripts/repository-glossary.ts";
import {
  avoidProblem,
  matchesSurface,
  usePattern,
} from "../../../scripts/surface-match.ts";
import { git } from "../../support/git-fixture.ts";
import {
  check,
  namesCheckFixture,
  put,
  samplePlainWords,
} from "./names-check-fixture.ts";

const repoRoot = join(import.meta.dir, "../../..");
const { emptyRepository } = namesCheckFixture();

const fixtureGlossary = `# Fixture glossary

**Toolkit command line**:
The Toolkit's command line.
_Avoid_: template bin

**Recorded hit**:
A known violation.
_Avoid_: allowlist (for a recorded hit)

**Recorded-hit approval**:
An approval on a recorded hit.
_Avoid_: allowlist, waiver; exception (for a recorded-hit approval)

**Citable origins**:
Repositories a standard may cite.
_Avoid_: allowed hosts

**Bootstrap**:
Creates a generated repository.
_Avoid_: scaffold (for Bootstrap)

**Names check**:
Checks names and prose.
_Avoid_: check (unqualified)
`;

function proseFixture(extraFiles: Readonly<Record<string, string>> = {}) {
  const root = emptyRepository();
  const files: Record<string, string> = {
    "GLOSSARY.md": fixtureGlossary,
    "GLOSSARY-MAP.md":
      "| Glossary | Owns | Where |\n| --- | --- | --- |\n| Root | Terms | [GLOSSARY.md](GLOSSARY.md) |\n",
    [recordedHitsFile]: JSON.stringify({ hits: [] }),
    [recordedProseHitsFile]: JSON.stringify({ hits: [] }),
    [recordedUnusedTermsFile]: JSON.stringify({ terms: [] }),
    "names-plain-words.json": samplePlainWords,
    [publicSurfaceFile]: JSON.stringify({
      exports: ["src/**/*.ts"],
      consumedExports: [],
      importers: [],
      contentPaths: ["wiki/**/*.md"],
    }),
    "docs/pattern.md": "Clean prose.\n",
    "src/pattern.ts": "export const pattern = 1;\n",
    ...extraFiles,
  };
  for (const [path, content] of Object.entries(files)) put(root, path, content);
  git(root, "add", "--", ...Object.keys(files));
  git(root, "commit", "--quiet", "-m", "fixture");
  return root;
}

test("every tracked in-scope Markdown file passes the prose gate with no stale recorded hits", () => {
  const glossary = readRepositoryGlossary(repoRoot);
  const recorded = readRecordedProseHits(
    readFileSync(join(repoRoot, recordedProseHitsFile), "utf8"),
  );
  const surface = readPublicSurface(
    readFileSync(join(repoRoot, publicSurfaceFile), "utf8"),
  );
  const result = proseProblemsIn(
    workingProseFiles(repoRoot, trackedFiles(repoRoot)),
    glossary,
    recorded,
    {
      patternOf: usePattern,
      nearestFolderOf: (path) => nearestFolder(path, glossary),
      formatAvoid: (source, terms) => avoidProblem(source, terms, "replace"),
      recordedFile: recordedProseHitsFile,
      contentPaths: surface.contentPaths ?? [],
      matchesContentPath: matchesSurface,
      includeStale: true,
      includeWarnings: false,
    },
  );
  expect(result.refusals).toEqual([]);
});

test("prose gate refuses bare Avoid words with file, line, word, every listing term, and a docs link", async () => {
  const root = proseFixture();
  put(root, "docs/pattern.md", "Keep the allowlist short.\n");
  const result = await check(root, ["docs/pattern.md"]);
  expect(result.code, result.stderr).toBe(1);
  expect(result.stderr).toBe(
    'docs/pattern.md:1 uses "allowlist", which GLOSSARY.md lists under Avoid for "Recorded hit", "Recorded-hit approval". Repair: Look in the glossary first; replace it with "Recorded hit", "Recorded-hit approval". (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#prose-avoid-word)\n',
  );
});

test("a refusal of waiver names both Recorded-hit approval and No-fault line from phrase Avoid entries", () => {
  const glossary = readRepositoryGlossary(repoRoot);
  const result = proseProblemsIn(
    [{ path: "docs/note.md", text: "Add a waiver here.\n" }],
    glossary,
    [],
    {
      patternOf: usePattern,
      nearestFolderOf: (path) => nearestFolder(path, glossary),
      formatAvoid: (source, terms) => avoidProblem(source, terms, "replace"),
      recordedFile: recordedProseHitsFile,
    },
  );
  expect(result.refusals).toHaveLength(1);
  expect(result.refusals[0]).toContain('"Recorded-hit approval"');
  expect(result.refusals[0]).toContain('"No-fault line"');
  expect(result.refusals[0]).toContain(
    "https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#prose-avoid-word",
  );
});

test("a phrase Avoid word wrapped across two lines is refused at its starting line", async () => {
  const root = proseFixture();
  put(
    root,
    "docs/pattern.md",
    "Line one.\nOnly allowed\nhosts work.\nAnd template\nbin too.\n",
  );
  const result = await check(root, ["docs/pattern.md"]);
  expect(result.code, result.stderr).toBe(1);
  expect(result.stderr).toContain('docs/pattern.md:2 uses "allowed hosts"');
  expect(result.stderr).toContain('docs/pattern.md:4 uses "template bin"');
});

test("names and prose agree on plurals for Avoid words", () => {
  const glossary = readGlossary(fixtureGlossary);
  for (const [avoid, plural] of [
    ["allowlist", "allowlists"],
    ["waiver", "waivers"],
    ["template bin", "template bins"],
  ] as const) {
    expect(nameUsesWord(plural, avoid)).toBe(true);
    const hit = proseProblemsIn(
      [{ path: "docs/note.md", text: `Uses ${plural} here.\n` }],
      glossary,
      [],
      {
        patternOf: usePattern,
        nearestFolderOf: (path) => nearestFolder(path, glossary),
        formatAvoid: (source, terms) => avoidProblem(source, terms, "replace"),
        recordedFile: recordedProseHitsFile,
      },
    );
    expect(hit.refusals).toHaveLength(1);
    expect(hit.refusals[0]).toContain(`uses "${avoid}"`);
  }
});

test("fenced code, indented code, inline code, link targets, marker comments, and block quotes are admitted", async () => {
  const root = proseFixture();
  put(
    root,
    "docs/pattern.md",
    [
      "```ts",
      "const allowlist = [];",
      "```",
      "",
      "~~~md",
      "waiver in tilde fence",
      "~~~",
      "",
      "    indented allowlist code",
      "",
      "\ttab indented waiver code",
      "",
      "Inline `allowlist` and ``template bin`` stay safe.",
      "See [the guide](https://example.com/allowlist/waiver) and <https://example.com/allowlist>.",
      "[ref]: https://example.com/allowlist",
      "<!-- BEGIN:agent-repo-template-block allowlist -->",
      "<!-- END:agent-repo-template-block allowlist -->",
      "<!-- fallow: allowlist -->",
      "> Quoted allowlist and waiver stay safe.",
      "Inline blanking keeps allowed `x` hosts safe.",
    ].join("\n"),
  );
  const result = await check(root, ["docs/pattern.md"]);
  expect(result).toEqual({ code: 0, stderr: "" });
});

test("blanking preserves line numbers after a fenced code block", async () => {
  const root = proseFixture();
  put(
    root,
    "docs/pattern.md",
    "Line 1\n```ts\nconst x = 1;\nconst y = 2;\n```\nLine 6 allowlist here.\n",
  );
  const result = await check(root, ["docs/pattern.md"]);
  expect(result.code, result.stderr).toBe(1);
  expect(result.stderr).toContain('docs/pattern.md:6 uses "allowlist"');
});

test("quoted strings, non-marker HTML comments, link text, and front matter descriptions are refused", async () => {
  const root = proseFixture();
  put(
    root,
    "docs/pattern.md",
    [
      'the "allowlist" file',
      "<!-- allowlist in ordinary comment -->",
      "See [the waiver](https://example.com/ok).",
    ].join("\n"),
  );
  const docResult = await check(root, ["docs/pattern.md"]);
  expect(docResult.code, docResult.stderr).toBe(1);
  expect(docResult.stderr).toContain('docs/pattern.md:1 uses "allowlist"');
  expect(docResult.stderr).toContain('docs/pattern.md:2 uses "allowlist"');
  expect(docResult.stderr).toContain('docs/pattern.md:3 uses "waiver"');

  put(
    root,
    ".agents/skills/demo/SKILL.md",
    "---\nname: demo\ndescription: Manages the allowlist.\n---\nBody.\n",
  );
  put(
    root,
    ".claude/agents/demo.md",
    "---\nname: demo\ndescription: Checks the waiver.\n---\nBody.\n",
  );
  const skillResult = await check(root, [".agents/skills/demo/SKILL.md"]);
  expect(skillResult.code, skillResult.stderr).toBe(1);
  expect(skillResult.stderr).toContain(
    '.agents/skills/demo/SKILL.md:3 uses "allowlist"',
  );
  const agentResult = await check(root, [".claude/agents/demo.md"]);
  expect(agentResult.code, agentResult.stderr).toBe(1);
  expect(agentResult.stderr).toContain(
    '.claude/agents/demo.md:3 uses "waiver"',
  );
});

test("deny-list paths and glossary files are admitted", () => {
  const root = proseFixture();
  const skipped = [
    "GLOSSARY.md",
    "GLOSSARY-MAP.md",
    "generated-repository/settings/GLOSSARY.md",
    ".changeset/patch-note.md",
    "CHANGELOG.md",
    "packages/a/CHANGELOG.md",
    "wiki/notes.md",
    ".agents/skills/fallow/SKILL.md",
    ".agents/skills/fallow-setup/SKILL.md",
  ];
  for (const path of skipped) {
    if (path !== "GLOSSARY.md" && path !== "GLOSSARY-MAP.md")
      put(root, path, "Uses allowlist and waiver.\n");
  }
  const glossary = readRepositoryGlossary(root);
  const surface = readPublicSurface(
    readFileSync(join(root, publicSurfaceFile), "utf8"),
  );
  const result = proseProblemsIn(
    skipped.map((path) => ({ path, text: "Uses allowlist and waiver.\n" })),
    glossary,
    [],
    {
      patternOf: usePattern,
      nearestFolderOf: (path) => nearestFolder(path, glossary),
      formatAvoid: (source, terms) => avoidProblem(source, terms, "replace"),
      recordedFile: recordedProseHitsFile,
      contentPaths: surface.contentPaths ?? [],
      matchesContentPath: matchesSurface,
    },
  );
  expect(result.refusals).toEqual([]);
});

test("a subject glossary Avoid word is enforced only under its own folder", async () => {
  const root = proseFixture({
    "GLOSSARY-MAP.md": [
      "| Glossary | Owns | Where |",
      "| --- | --- | --- |",
      "| Root | Terms | [GLOSSARY.md](GLOSSARY.md) |",
      "| Area | Local | [docs/area/GLOSSARY.md](docs/area/GLOSSARY.md) |",
    ].join("\n"),
    "docs/area/GLOSSARY.md":
      "# Area\n\n**Local term**:\nOnly in area.\n_Avoid_: gizmo\n",
  });
  put(root, "docs/area/pattern.md", "Mentions gizmo inside area.\n");
  put(root, "docs/pattern.md", "Mentions gizmo outside area.\n");
  const inside = await check(root, ["docs/area/pattern.md"]);
  expect(inside.code, inside.stderr).toBe(1);
  expect(inside.stderr).toContain('docs/area/pattern.md:1 uses "gizmo"');
  const outside = await check(root, ["docs/pattern.md"]);
  expect(outside).toEqual({ code: 0, stderr: "" });
});

test("soft noted Avoid words warn without failing and preferred terms are masked", async () => {
  const root = proseFixture();
  put(root, "docs/pattern.md", "Run the scaffold and an exception.\n");
  const warned = await check(root, ["docs/pattern.md"]);
  expect(warned.code, warned.stderr).toBe(0);
  expect(warned.stderr).toContain('docs/pattern.md:1 warning: uses "scaffold"');
  expect(warned.stderr).toContain('"Bootstrap"');
  expect(warned.stderr).toContain(
    'docs/pattern.md:1 warning: uses "exception"',
  );
  expect(warned.stderr).toContain('"Recorded-hit approval"');

  put(root, "docs/pattern.md", "The Names check runs cleanly.\n");
  const clean = await check(root, ["docs/pattern.md"]);
  expect(clean).toEqual({ code: 0, stderr: "" });
});

test("--staged checks staged Markdown text and --tool-call checks Write content", async () => {
  const root = proseFixture({ "docs/pattern.md": "Clean prose.\n" });
  put(root, "docs/pattern.md", "Staged allowlist hit.\n");
  git(root, "add", "--", "docs/pattern.md");
  put(root, "docs/pattern.md", "Working tree is clean again.\n");
  const staged = await check(root, ["--staged"]);
  expect(staged.code, staged.stderr).toBe(1);
  expect(staged.stderr).toContain('docs/pattern.md:1 uses "allowlist"');

  const hookInput = JSON.stringify({
    tool_name: "Write",
    cwd: root,
    tool_input: {
      file_path: "docs/pattern.md",
      content: "Write call uses allowlist.\n",
    },
  });
  const toolCall = await check(root, ["--tool-call"], () =>
    Promise.resolve(hookInput),
  );
  expect(toolCall.code, toolCall.stderr).toBe(1);
  expect(toolCall.stderr).toContain('docs/pattern.md:1 uses "allowlist"');
});

test("--against refuses a new prose hit, refuses recorded-list growth, and flags stale recorded hits", async () => {
  const root = proseFixture({ "docs/pattern.md": "Clean prose.\n" });
  put(root, "docs/pattern.md", "New allowlist hit.\n");
  const newHit = await check(root, ["--against", "HEAD"]);
  expect(newHit.code, newHit.stderr).toBe(1);
  expect(newHit.stderr).toContain('docs/pattern.md:1 uses "allowlist"');

  put(
    root,
    recordedProseHitsFile,
    JSON.stringify({
      hits: [
        { path: "docs/pattern.md", word: "allowlist", reason: "unapproved" },
      ],
    }),
  );
  const grown = await check(root, ["--against", "HEAD"]);
  expect(grown.code, grown.stderr).toBe(1);
  expect(grown.stderr).toContain(
    `${recordedProseHitsFile} adds a recorded prose hit for "allowlist" in docs/pattern.md`,
  );

  put(root, "docs/pattern.md", "Clean prose again.\n");
  put(
    root,
    recordedProseHitsFile,
    JSON.stringify({
      hits: [
        {
          path: "docs/pattern.md",
          word: "allowlist",
          reason: "fixed",
          approved: "#510",
        },
      ],
    }),
  );
  const stale = await check(root, ["--against", "HEAD"]);
  expect(stale.code, stale.stderr).toBe(1);
  expect(stale.stderr).toContain(
    `${recordedProseHitsFile} records "allowlist" in docs/pattern.md, which no longer occurs.`,
  );
});

test("non-BMP emoji before autolinks, marker comments, and preferred terms preserves UTF-16 blanking offsets", async () => {
  const root = proseFixture();
  put(
    root,
    "docs/pattern.md",
    [
      "Ship 🚀🚀 <https://example.com/allowlist> cleanly.",
      "Ship 🚀🚀 <!-- BEGIN:demo allowlist --> cleanly.",
      "Ship 🚀🚀 Names check cleanly.",
    ].join("\n"),
  );
  const result = await check(root, ["docs/pattern.md"]);
  expect(result).toEqual({ code: 0, stderr: "" });
});

test("bare and noted Avoid entries differing only in casing or punctuation emit only a refusal, not a duplicate warning", () => {
  const glossary = readGlossary(`# Fixture glossary

**Recorded hit**:
A known violation.
_Avoid_: allow-list (for a recorded hit)

**Recorded-hit approval**:
An approval on a recorded hit.
_Avoid_: Allow List
`);
  const result = proseProblemsIn(
    [{ path: "docs/note.md", text: "Uses allow list here.\n" }],
    glossary,
    [],
    {
      patternOf: usePattern,
      nearestFolderOf: (path) => nearestFolder(path, glossary),
      formatAvoid: (source, terms) => avoidProblem(source, terms, "replace"),
      recordedFile: recordedProseHitsFile,
      includeWarnings: true,
    },
  );
  expect(result.refusals).toHaveLength(1);
  expect(result.warnings).toEqual([]);
});
