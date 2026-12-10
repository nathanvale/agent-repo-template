# subject-interface-imports

An import or re-export from outside a Subject folder (`src/<subject>/`) targets an internal file instead of its Subject interface (`<subject>.ts`), its Subject command (`command.ts`) or a listed shipped file. When `restrictSubjectCommandImports` is on, a Subject command (`src/<subject>/command.ts`) may import only `agent-cli-kernel`, `src/shared/` and its own Subject interface (`./<subject>.ts`). When `restrictCommandDeclarations` is on, kernel `command(...)` and `changing(...)` declarations appear only in `command.ts` files and the Front door registry. When `restrictCommandRegistryImports` is on, each listed command registry file (`commandRegistryFiles`, such as `src/front-door-commands.ts`) may import only a Subject command (`./<subject>/command.ts`) from any Subject folder (and may import from `src/shared/`).

## Why

Subject folders keep each subject's internal helpers private. Reaching past the Subject interface couples callers and tests to internal file layout, putting logic or kernel command declarations in arbitrary files blurs the seam between the Subject command and the Subject interface, and letting the command registry import Subject interfaces or internals bypasses Subject commands.

## Bad

```ts
import { verdict } from "../planted-faults/verdict.ts";
```

In `src/pending/command.ts`:

```ts
import { rows } from "./rows.ts";
```

In `src/pending/pending.ts`:

```ts
import { command } from "agent-cli-kernel";
export const pending = command({});
```

In `src/front-door-commands.ts`:

```ts
import { executeTasksRun } from "./tasks/tasks.ts";
```

## Good

```ts
import { runPlantedFaultReplay } from "../planted-faults/planted-faults.ts";
```

In `src/pending/command.ts`:

```ts
import { command } from "agent-cli-kernel";
import { readPendingChanges } from "./pending.ts";
```

In `src/front-door-commands.ts`:

```ts
import { tasksRunCommand } from "./tasks/command.ts";
```
