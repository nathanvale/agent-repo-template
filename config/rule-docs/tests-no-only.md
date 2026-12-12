# tests-no-only

A committed `.only` on `test`, `it` or `describe` in a test file, read as a member (`test.only`), a computed member (`test["only"]`), through an alias (`const api = test; api.only`) or by destructuring (`const { only } = test`).

## Why

A run with `--only` runs only the tests marked `.only` and skips every other test, yet it still reports green. A `.only` left in a commit hides the rest of the suite from that run.

## Bad

```ts
import { test } from "bun:test";

test.only("refuses an empty name", () => {});
```

## Good

```ts
import { test } from "bun:test";

test("refuses an empty name", () => {});
```
