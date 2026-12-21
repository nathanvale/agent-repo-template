---
"bun-typescript-template": patch
---

`repo-settings` now refuses a live label whose color is not six hexadecimal digits. A `--fixtures` file with a malformed label, or with labels that are not an array, is refused, naming the label; before this, such labels were dropped or misread. The GitHub fixture answers 422 for a label with a blank name or an invalid color.

Action: None.
