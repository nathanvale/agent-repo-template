# tests-use-test-folder

`tmpdir`, `mkdtemp` and `mkdtempSync` calls (the test folder helper file is exempt).

## Why

These ignore `STATE_TEST_DIR`, so a run on a chosen filesystem misses the folder the test made. The shared helper honours `STATE_TEST_DIR` and the guarded test runner's per-run parent folder, which the runner removes after the run; a direct `bun test` run can leave the folder behind.

## Bad

```ts
import { mkdtempSync } from "node:fs";

const folder = mkdtempSync("work-");
```

## Good

```ts
const folder = testFolder("work-");
```
