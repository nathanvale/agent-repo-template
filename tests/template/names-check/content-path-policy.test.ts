import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  check,
  givenStagedAndAgainst,
  namesCheckFixture,
  put,
  unknownPathLine,
} from "./names-check-fixture.ts";

const { plainWordsRepository } = namesCheckFixture();

function surface(extra: object): string {
  return JSON.stringify({
    exports: ["src/*.ts"],
    consumedExports: [],
    importers: [],
    ...extra,
  });
}

function repositoryWithNote(notes = ["wiki/fender.md"]): string {
  const root = plainWordsRepository();
  put(root, publicSurfaceFile, surface({ contentPaths: ["wiki/**/*.md"] }));
  for (const note of notes) put(root, note, "# A note\n");
  git(root, "add", "--", publicSurfaceFile, ...notes);
  git(root, "commit", "--quiet", "-m", "note");
  return root;
}

function hostLine(path: string): string {
  return `${path} uses "host" with no qualifier. Repair: Look in the glossary first; add a word that says which host it is. (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#qualify-word)\n`;
}

async function stagedAndAgainst(root: string): Promise<string[]> {
  return [
    (await check(root, ["--staged"])).stderr,
    (await check(root, ["--against", "HEAD"])).stderr,
  ];
}

test(
  "a note the base exempted supplies no base word once its content path is removed",
  async () => {
    const root = repositoryWithNote();
    put(root, publicSurfaceFile, surface({}));
    put(root, "src/fender.ts", "export {};\n");
    git(root, "add", "--", publicSurfaceFile, "src/fender.ts");
    for (const stderr of await stagedAndAgainst(root))
      expect(stderr).toContain(unknownPathLine("src/fender.ts", "fender"));
  },
  processWatchdog(2),
);

test(
  "a note a narrowed content path no longer matches is judged as a new name",
  async () => {
    const root = repositoryWithNote();
    put(
      root,
      publicSurfaceFile,
      surface({
        contentPaths: ["wiki/notes/*.md"],
        approved: { contentPaths: { "wiki/notes/*.md": "MAG-1" } },
      }),
    );
    git(root, "add", "--", publicSurfaceFile);
    for (const stderr of await stagedAndAgainst(root)) {
      expect(stderr).toContain(unknownPathLine("wiki", "wiki"));
      expect(stderr).toContain(unknownPathLine("wiki/fender.md", "fender"));
    }
  },
  processWatchdog(2),
);

const contentFolderLines = [
  unknownPathLine("wiki", "wiki"),
  unknownPathLine("wiki/fender", "fender"),
];

const shrinks: readonly (readonly [string, object])[] = [
  ["removed", {}],
  [
    "moved to another folder",
    {
      contentPaths: ["notes/**/*.md"],
      approved: { contentPaths: { "notes/**/*.md": "MAG-1" } },
    },
  ],
];

const fileChanges: readonly (readonly [
  string,
  string,
  (root: string) => void,
  readonly string[],
])[] = [
  [
    "a code file added beside a deleted note",
    "wiki/fender/apply.ts",
    (root) => {
      git(root, "rm", "--quiet", "--", "wiki/fender/jazz.md");
      put(root, "wiki/fender/apply.ts", "export {};\n");
      git(root, "add", "--", "wiki/fender/apply.ts");
    },
    contentFolderLines,
  ],
  [
    "a note renamed to a code file",
    "wiki/fender/apply.ts",
    (root) =>
      git(root, "mv", "--", "wiki/fender/jazz.md", "wiki/fender/apply.ts"),
    contentFolderLines,
  ],
  [
    "a note moved under a known folder with its name kept",
    "wiki/apply/jazz.md",
    (root) => {
      mkdirSync(join(root, "wiki/apply"));
      git(root, "mv", "--", "wiki/fender/jazz.md", "wiki/apply/jazz.md");
    },
    [
      unknownPathLine("wiki/apply/jazz.md", "jazz"),
      unknownPathLine("wiki", "wiki"),
    ],
  ],
];

for (const [shrink, policy] of shrinks)
  for (const [change, given, makeChange, lines] of fileChanges)
    test(
      `${change} in the change whose content path is ${shrink} is judged in every mode`,
      async () => {
        const root = repositoryWithNote(["wiki/fender/jazz.md"]);
        put(root, publicSurfaceFile, surface(policy));
        git(root, "add", "--", publicSurfaceFile);
        makeChange(root);
        const refused = {
          code: 1,
          stderr: lines.map((line) => `${line}\n`).join(""),
        };
        expect(await givenStagedAndAgainst(root, given)).toEqual([
          refused,
          refused,
          refused,
        ]);
      },
      processWatchdog(3),
    );

test(
  "a note with a Qualify word is judged in --staged and --against once its content path is removed",
  async () => {
    const root = plainWordsRepository();
    put(root, publicSurfaceFile, surface({ contentPaths: ["pattern/*.md"] }));
    put(root, "pattern/host.md", "# A note\n");
    git(root, "add", "--", publicSurfaceFile, "pattern/host.md");
    git(root, "commit", "--quiet", "-m", "note");
    put(root, publicSurfaceFile, surface({}));
    git(root, "add", "--", publicSurfaceFile);
    expect(await stagedAndAgainst(root)).toEqual([
      hostLine("pattern/host.md"),
      hostLine("pattern/host.md"),
    ]);
  },
  processWatchdog(2),
);

test(
  "a content path the extension rule now refuses can be removed in --staged, --against and a tool call",
  async () => {
    const root = plainWordsRepository();
    put(root, publicSurfaceFile, surface({ contentPaths: ["wiki/**/*.yaml"] }));
    git(root, "add", "--", publicSurfaceFile);
    git(root, "commit", "--quiet", "-m", "a content path an older rule kept");
    put(root, publicSurfaceFile, surface({}));
    git(root, "add", "--", publicSurfaceFile);
    const call = JSON.stringify({
      tool_name: "Write",
      tool_input: { file_path: join(root, "src/apply.ts") },
    });
    const passed = { code: 0, stderr: "" };
    expect([
      await check(root, ["--staged"]),
      await check(root, ["--against", "HEAD"]),
      await check(root, ["--tool-call"], () => Promise.resolve(call)),
    ]).toEqual([passed, passed, passed]);
  },
  processWatchdog(3),
);
