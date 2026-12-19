import { expect, test } from "bun:test";
import {
  recordedHitsFile,
  recordedUnusedTermsFile,
} from "../../../scripts/glossary.ts";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import { recordedProseHitsFile } from "../../../scripts/repository-glossary.ts";
import { git } from "../../support/git-fixture.ts";
import { check, namesCheckFixture, put } from "./names-check-fixture.ts";

const { emptyRepository } = namesCheckFixture();

const glossaryAvoidingBlocker = `# Fixture glossary

**Waiting decision**:
A decision someone must make before work goes on.
_Avoid_: blocker
`;

const plainWords = JSON.stringify({
  words: ["adr", "docs", "gizmo", "notes"].map((word) => ({
    word,
    reason: "File name word in this fixture.",
  })),
});

const withStatus = (status: string) =>
  `---\nstatus: ${status}\n---\n\n# Gizmo\n\nA blocker in this record.\n`;

const decisionRecords: Readonly<Record<string, string>> = {
  "docs/adr/0001-gizmo.md": withStatus("accepted"),
  "docs/adr/0002-gizmo.md": withStatus("proposed"),
  "docs/adr/0003-gizmo.md":
    "---\nstatus: superseded\nsuperseded_by: 0001-gizmo.md\n---\n\n# Gizmo\n\nA blocker in this record.\n",
  "docs/adr/0004-gizmo.md":
    "# Gizmo\n\n**Status:** Accepted\n\nA blocker in this record.\n",
  "docs/adr/0006-gizmo.md":
    "# Gizmo\r\n\r\nStatus: superseded by 0001\r\n\r\nA blocker in this record.\r\n",
  "docs/adr/0007-gizmo.md": withStatus('"accepted"'),
  "docs/adr/0005-gizmo.md":
    "# Gizmo\n\n## Context\n\nStatus: accepted\n\nA blocker in this record.\n",
  "docs/notes.md": withStatus("accepted"),
};

function refusal(at: string): string {
  return `${at} uses "blocker", which GLOSSARY.md lists under Avoid for "Waiting decision". Repair: Look in the glossary first; replace it with "Waiting decision". (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#prose-avoid-word)\n`;
}

function fixtureRepository(recorded: unknown): string {
  const root = emptyRepository();
  const files: Record<string, string> = {
    "GLOSSARY.md": glossaryAvoidingBlocker,
    [recordedHitsFile]: JSON.stringify({ hits: [] }),
    [recordedProseHitsFile]: JSON.stringify(recorded),
    [recordedUnusedTermsFile]: JSON.stringify({ terms: [] }),
    "names-plain-words.json": plainWords,
    [publicSurfaceFile]: JSON.stringify({
      exports: [],
      consumedExports: [],
      importers: [],
    }),
  };
  for (const [path, content] of Object.entries(files)) put(root, path, content);
  git(root, "add", "--", ...Object.keys(files));
  git(root, "commit", "--quiet", "-m", "fixture");
  return root;
}

test("the prose gate skips an accepted or superseded decision record, read from its front matter or opening status line, and still refuses a proposed record and every other file", async () => {
  const root = fixtureRepository({ hits: [] });
  for (const [path, content] of Object.entries(decisionRecords))
    put(root, path, content);
  git(root, "add", "--", ...Object.keys(decisionRecords));
  const result = await check(root, ["--staged"]);
  expect(result.code, result.stderr).toBe(1);
  expect(result.stderr).toBe(
    refusal("docs/adr/0002-gizmo.md:7") +
      refusal("docs/adr/0005-gizmo.md:7") +
      refusal("docs/notes.md:7"),
  );
});

test("a names check against a revision keeps a recorded prose hit in an accepted decision record, which it skips, without calling the hit stale", async () => {
  const records = {
    "docs/adr/0001-gizmo.md": withStatus("accepted"),
    "docs/adr/0002-gizmo.md": withStatus("proposed"),
  };
  const root = fixtureRepository({
    hits: Object.keys(records).map((path) => ({
      path,
      word: "blocker",
      reason: "Recorded in this fixture.",
    })),
  });
  for (const [path, content] of Object.entries(records))
    put(root, path, content);
  git(root, "add", "--", ...Object.keys(records));
  git(root, "commit", "--quiet", "-m", "records");
  const result = await check(root, ["--against", "HEAD"]);
  expect({ code: result.code, stderr: result.stderr }).toEqual({
    code: 0,
    stderr: "",
  });
});
