---
"bun-typescript-template": patch
---

`tests-no-sleep` in `config/template-rules.mjs` now catches `globalThis.Bun.sleep`, nested destructuring from `globalThis`, and static template literal member keys such as `` Bun[`sleep`] ``. The Platform comment vocabulary that `no-comments` checks moves word for word into `config/platform-rules.mjs` as `platformForms`, so `config/template-rules.mjs` stays within its recorded file-size cap.
