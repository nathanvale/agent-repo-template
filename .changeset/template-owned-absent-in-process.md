---
"bun-typescript-template": patch
---

`check:in-process-functions` now admits a new file recorded `absent: true` when `public-surface.json` lists it under `templateOwnedPaths`. A Template upgrade adds template-owned scripts whose tests stay in the template, so the generated repository's coverage report never names them; before this, the upgrade's own recorded entries were refused as new files absent from the report. A new file the template does not own is still refused.
