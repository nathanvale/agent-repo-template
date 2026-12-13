---
"bun-typescript-template": patch
---

`bun run pin:move` now stops its check command and regenerate step at `templateUpgrade.checkTimeoutSeconds` from the repository's package.json (default 900 seconds) instead of a fixed 240 seconds, and a check that runs past the limit names the key in its repair. A Template upgrade check step that runs past the limit now names the three steps that work: `upgrade recover`, raise and commit the key in the repository's own package.json, then `upgrade apply` again.
