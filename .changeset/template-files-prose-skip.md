---
"bun-typescript-template": patch
---

Fixed the prose gate refusing words in Markdown files a generated repository has never edited, such as `.github/pull_request_template.md` and `.github/instructions/src.instructions.md`, when the repository's glossary lists those words under Avoid. Bootstrap, and so every Template upgrade, now records in `.template.json` under `templateFilesSha256` the sha256 of every Markdown file it wrote. The prose gate skips a file while its text still matches that hash; once the repository edits the file, it is judged as the repository's own prose again. This covers every Markdown file Bootstrap writes, so an unedited `AGENTS.md`, `README.md`, `CODING_STANDARDS.md` or `docs/agents/` page is skipped too, until the repository edits it. A recorded prose hit in a skipped file is not reported as stale.

Action: none. The next Template upgrade writes the hashes.

The names check now knows the words of every file and folder name a template lint rule requires, whatever the repository's glossary holds: `refusal-entry.ts` (`repair-through-refusal-line`, `entry-names-repair`), `strict-text.ts` (`decoder-owner`), `branch-changes.ts` (`git-path-list-owner`), `tests/support/test-folder.ts` (`tests-use-test-folder`) and `src/shared/` (loose source files). A repository that adds its own file under one of those names no longer has the names check refuse a word the template made it use. A repository that already lists one of those words (such as `shared`) in `names-plain-words.json` may keep it there.
