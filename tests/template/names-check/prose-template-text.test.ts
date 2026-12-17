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

const plainWords = JSON.stringify({
  words: ["agents", "docs", "issue", "owned", "tracker"].map((word) => ({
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

const ownRefusals =
  'docs/agents/issue-tracker.md:3 uses "blocker", which GLOSSARY.md lists under Avoid for "Waiting decision". Repair: Look in the glossary first; replace it with "Waiting decision". Docs: GLOSSARY.md#language\n' +
  'docs/agents/issue-tracker.md:11 uses "blocker", which GLOSSARY.md lists under Avoid for "Waiting decision". Repair: Look in the glossary first; replace it with "Waiting decision". Docs: GLOSSARY.md#language\n';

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
        ? { templateOwnedPaths: { "docs/owned.md": "100644 0123abcd" } }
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
  put(root, "docs/agents/issue-tracker.md", trackerWithBlock);
  put(root, "docs/owned.md", "The template's blocker line.\n");
  git(root, "add", "--", "docs/agents/issue-tracker.md", "docs/owned.md");
  return root;
}

test("a generated repository's prose gate skips its recorded Marked blocks and template-owned files, and still refuses its own lines", async () => {
  const result = await check(generatedRepository(true), ["--staged"]);
  expect(result.code, result.stderr).toBe(1);
  expect(result.stderr).toBe(ownRefusals);
});

test("without a template stamp the prose gate still reads Marked block text and every Markdown file", async () => {
  const result = await check(generatedRepository(false), ["--staged"]);
  expect(result.code, result.stderr).toBe(1);
  expect(result.stderr).toBe(
    'docs/agents/issue-tracker.md:3 uses "blocker", which GLOSSARY.md lists under Avoid for "Waiting decision". Repair: Look in the glossary first; replace it with "Waiting decision". Docs: GLOSSARY.md#language\n' +
      'docs/agents/issue-tracker.md:7 uses "blocker", which GLOSSARY.md lists under Avoid for "Waiting decision". Repair: Look in the glossary first; replace it with "Waiting decision". Docs: GLOSSARY.md#language\n' +
      'docs/agents/issue-tracker.md:11 uses "blocker", which GLOSSARY.md lists under Avoid for "Waiting decision". Repair: Look in the glossary first; replace it with "Waiting decision". Docs: GLOSSARY.md#language\n' +
      'docs/owned.md:1 uses "blocker", which GLOSSARY.md lists under Avoid for "Waiting decision". Repair: Look in the glossary first; replace it with "Waiting decision". Docs: GLOSSARY.md#language\n',
  );
});
