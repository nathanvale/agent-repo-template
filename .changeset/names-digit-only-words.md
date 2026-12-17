---
"bun-typescript-template": patch
---

The names check no longer judges a word made only of digits in a file or folder name, anywhere: case files such as `001.json` and numbered ADR files such as `docs/adr/0007-<slug>.md` pass, while a word that mixes digits and letters, such as `v2`, is still judged. Leading calendar dates are still stripped as before.

Action: None. Generated repositories take the shipped scripts/plain-words.ts on the next Template upgrade; names that were refused only for their digits then pass.
