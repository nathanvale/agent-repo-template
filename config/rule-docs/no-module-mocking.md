# no-module-mocking

Module mocking with `vi.mock`, `vi.doMock`, `jest.mock` and similar calls.

## Why

Replacing a whole module hides the real interface, so a test can pass against a mock that the real code no longer matches. Passing a fake through a real interface keeps the test honest.

## Bad

```ts
import { vi } from "vitest";

vi.mock("./database");
```

## Good

```ts
const service = createService(fakeDatabase);
```
