---
"bun-typescript-template": minor
---

Added --repository and --plan to bun run pin-move so a generated repository's owner can preview kernel change notes and move its kernel Pin onto a new branch, with install, pointer skill updates, and check command verification.

Action: Nothing to do by hand: run bun run pin:plan <full kernel commit> --repository <path> from the template to preview, then bun run pin:move <full kernel commit> --repository <path> to move the Pin. The template's docs/template-upgrade.md, section "Moving a generated repository's Pin", covers what a Pin move needs and leaves behind.
