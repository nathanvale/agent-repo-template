import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  recordedHitsFile,
  recordedUnusedTermsFile,
} from "../../../scripts/glossary.ts";
import { publicSurfaceFile } from "../../../scripts/public-surface.ts";
import { recordedProseHitsFile } from "../../../scripts/repository-glossary.ts";
import { git } from "../../support/git-fixture.ts";
import { check, namesCheckFixture, put } from "./names-check-fixture.ts";

const { emptyRepository } = namesCheckFixture();

const plainWords = JSON.stringify({
  words: [
    "agents",
    "docs",
    "edited",
    "elsewhere",
    "issue",
    "owned",
    "readme",
    "shipped",
    "tracker",
    "turbo",
    "unrecorded",
  ].map((word) => ({
    word,
    reason: "File name word in this fixture.",
  })),
});

const glossaryAvoidingBlocker = `# Fixture glossary

**Waiting decision**:
A decision someone must make before work goes on.
_Avoid_: blocker
`;

const trackerWithBlock = `# Issue tracker

Our own line names a blocker.

<!-- BEGIN:agent-repo-template-issue-tracker -->

- **Open blockers**: the template's own line.

<!-- END:agent-repo-template-issue-tracker -->

A second blocker of our own.
`;

const otherToolBlock = `# Notes

<!-- BEGIN:turborepo-agent-rules -->

A blocker line another tool writes and rewrites.

<!-- END:turborepo-agent-rules -->
`;

const blockInOtherFile = `# Elsewhere

<!-- BEGIN:agent-repo-template-issue-tracker -->

A blocker in a block the stamp records for another file.

<!-- END:agent-repo-template-issue-tracker -->
`;

function refusal(at: string): string {
  return `${at} uses "blocker", which GLOSSARY.md lists under Avoid for "Waiting decision". Repair: Look in the glossary first; replace it with "Waiting decision". (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-names.md#prose-avoid-word)\n`;
}

const stagedFiles: Readonly<Record<string, string>> = {
  "README.md": "Our README names a blocker.\n",
  "docs/agents/issue-tracker.md": trackerWithBlock,
  "docs/elsewhere.md": blockInOtherFile,
  "docs/owned.md": "The template's blocker line.\n",
  "docs/turbo.md": otherToolBlock,
};

function generatedRepository(stamped: boolean): string {
  const root = emptyRepository();
  const files: Record<string, string> = {
    "GLOSSARY.md": glossaryAvoidingBlocker,
    [recordedHitsFile]: JSON.stringify({ hits: [] }),
    [recordedProseHitsFile]: JSON.stringify({ hits: [] }),
    [recordedUnusedTermsFile]: JSON.stringify({ terms: [] }),
    "names-plain-words.json": plainWords,
    [publicSurfaceFile]: JSON.stringify({
      exports: [],
      consumedExports: [],
      importers: [],
      ...(stamped
        ? {
            templatePaths: ["README.md"],
            templateOwnedPaths: { "docs/owned.md": "100644 0123abcd" },
          }
        : {}),
    }),
    ...(stamped
      ? {
          ".template.json": JSON.stringify({
            templateRevision: "0".repeat(40),
            issueTrackerBlockSha256: "0".repeat(64),
          }),
        }
      : {}),
  };
  for (const [path, content] of Object.entries(files)) put(root, path, content);
  git(root, "add", "--", ...Object.keys(files));
  git(root, "commit", "--quiet", "-m", "fixture");
  for (const [path, content] of Object.entries(stagedFiles))
    put(root, path, content);
  git(root, "add", "--", ...Object.keys(stagedFiles));
  return root;
}

test("a generated repository's prose gate skips its recorded Marked blocks, other tools' blocks and template-owned files, and still refuses its own lines", async () => {
  const result = await check(generatedRepository(true), ["--staged"]);
  expect(result.code, result.stderr).toBe(1);
  expect(result.stderr).toBe(
    refusal("README.md:1") +
      refusal("docs/agents/issue-tracker.md:3") +
      refusal("docs/agents/issue-tracker.md:11") +
      refusal("docs/elsewhere.md:5"),
  );
});

test("without a template stamp the prose gate reads template Marked blocks and every Markdown file, and skips only other tools' blocks", async () => {
  const result = await check(generatedRepository(false), ["--staged"]);
  expect(result.code, result.stderr).toBe(1);
  expect(result.stderr).toBe(
    refusal("README.md:1") +
      refusal("docs/agents/issue-tracker.md:3") +
      refusal("docs/agents/issue-tracker.md:7") +
      refusal("docs/agents/issue-tracker.md:11") +
      refusal("docs/elsewhere.md:5") +
      refusal("docs/owned.md:1"),
  );
});

const shippedTemplate =
  "## Review\n\nName each blocker the reviewer should know.\n";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

test("a file Bootstrap wrote whole is skipped while its text still matches the hash the stamp records, and judged again once the repository edits it", async () => {
  const root = emptyRepository();
  const files: Record<string, string> = {
    "GLOSSARY.md": glossaryAvoidingBlocker,
    [recordedHitsFile]: JSON.stringify({ hits: [] }),
    [recordedProseHitsFile]: JSON.stringify({ hits: [] }),
    [recordedUnusedTermsFile]: JSON.stringify({ terms: [] }),
    "names-plain-words.json": plainWords,
    [publicSurfaceFile]: JSON.stringify({
      exports: [],
      consumedExports: [],
      importers: [],
    }),
    ".template.json": JSON.stringify({
      templateRevision: "0".repeat(40),
      templateFilesSha256: {
        "docs/shipped.md": sha256(shippedTemplate),
        "docs/edited.md": sha256(shippedTemplate),
      },
    }),
  };
  for (const [path, content] of Object.entries(files)) put(root, path, content);
  git(root, "add", "--", ...Object.keys(files));
  git(root, "commit", "--quiet", "-m", "fixture");
  const staged: Record<string, string> = {
    "docs/shipped.md": shippedTemplate,
    "docs/edited.md": `${shippedTemplate}Our own blocker line.\n`,
    "docs/unrecorded.md": shippedTemplate,
  };
  for (const [path, content] of Object.entries(staged))
    put(root, path, content);
  git(root, "add", "--", ...Object.keys(staged));
  const result = await check(root, ["--staged"]);
  expect(result.code, result.stderr).toBe(1);
  expect(result.stderr).toBe(
    refusal("docs/edited.md:3") +
      refusal("docs/edited.md:4") +
      refusal("docs/unrecorded.md:3"),
  );
});

test("a names check against a revision keeps a recorded prose hit in an unchanged template file, which it skips, without calling the hit stale", async () => {
  const root = emptyRepository();
  const files: Record<string, string> = {
    "GLOSSARY.md": glossaryAvoidingBlocker,
    [recordedHitsFile]: JSON.stringify({ hits: [] }),
    [recordedProseHitsFile]: JSON.stringify({
      hits: [
        {
          path: "docs/shipped.md",
          word: "blocker",
          reason: "Recorded before the template file skip.",
        },
      ],
    }),
    [recordedUnusedTermsFile]: JSON.stringify({ terms: [] }),
    "names-plain-words.json": plainWords,
    [publicSurfaceFile]: JSON.stringify({
      exports: [],
      consumedExports: [],
      importers: [],
    }),
    ".template.json": JSON.stringify({
      templateRevision: "0".repeat(40),
      templateFilesSha256: { "docs/shipped.md": sha256(shippedTemplate) },
    }),
    "docs/shipped.md": shippedTemplate,
  };
  for (const [path, content] of Object.entries(files)) put(root, path, content);
  git(root, "add", "--", ...Object.keys(files));
  git(root, "commit", "--quiet", "-m", "fixture");
  const result = await check(root, ["--against", "HEAD"]);
  expect({ code: result.code, stderr: result.stderr }).toEqual({
    code: 0,
    stderr: "",
  });
});
