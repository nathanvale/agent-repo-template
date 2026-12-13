---
"bun-typescript-template": patch
---

A Test run that is not strict (a local `bun run test` or `bun run check`, without `CI=true`) still warns when new entries appear in the system temp folder outside the test run folder, but no longer gives a Repair line or tells you to remove them. A local run cannot tell whether its own tests or another program on the machine made them, so the warning now says to leave them in place. A strict run (`CI=true`, as on the Hosted check) still refuses any new entry owned by the user it runs as, other than a live test run folder or Bun's own bun-node folder, and names the repair. In a Workspace the same change is in `packages/test-support/src/test-run.ts`.
