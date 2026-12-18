---
"bun-typescript-template": patch
---

The names check no longer judges a word made only of ASCII digits in a file or folder name, anywhere in the repository: case files such as `001.json` and numbered files outside `docs/adr/`, such as `notes/0007-<slug>.md`, pass. A word that mixes digits and letters, such as `v2` or `3d`, is still judged, and exported symbols are judged as before. Leading calendar dates are still stripped. Numbered ADR files under `docs/adr/` already passed from template b06870fb.

Action: None. Generated repositories take the shipped scripts/plain-words.ts on the next Template upgrade; names that were refused only for their digits then pass.
