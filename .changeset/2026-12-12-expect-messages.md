---
"bun-typescript-template": minor
---

Three new template lint rules check tests at error level: `require-exit-code-message` refuses `expect(<x>.exitCode)` or `expect(<x>.code)` with no message or a constant one, `no-collapsed-boolean-expect` refuses a comparison or logical subject checked against `true` or `false`, and `require-awaited-async-expect` refuses an `expect(...).resolves` or `.rejects` chain that is neither awaited nor returned. They live in the new `config/expect-rules.mjs`, which `config/template-rules.mjs` spreads in. The new `scripts/rewrites/expect-messages.ts` adds the run's own `stderr` (or an error's `message`) as the expect message where the types prove it, and lists every other exit-code expect as `file:line reason`.

Action: Fix your own hits before or in the upgrade that brings these rules; the rules are not ratcheted and no recorded hit is accepted. Count them with `bun run lint 2>&1 | grep -cE 'require-exit-code-message|no-collapsed-boolean-expect|require-awaited-async-expect'`, run `bun scripts/rewrites/expect-messages.ts tests` to add the messages it can prove, then fix each line it lists and each collapsed boolean by hand: an expect per side, or one on the whole value.
