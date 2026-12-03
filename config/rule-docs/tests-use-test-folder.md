# tests-use-test-folder

`tmpdir`, `mkdtemp` and `mkdtempSync` calls (the test folder helper file is exempt).

## Why

These ignore `STATE_TEST_DIR`, so a run on a chosen filesystem misses the folder the test made. The shared helper honours that setting and cleans up the same way every time.

## Bad

```ts
import { mkdtempSync } from "node:fs";

const folder = mkdtempSync("work-");
```

## Good

```ts
const folder = testFolder("work-");
```
