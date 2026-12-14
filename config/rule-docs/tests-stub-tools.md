# tests-stub-tools

## Why

Symlinking or copying a host system binary such as `/bin/true` or `/usr/bin/env` as a fake tool couples the test to how that host binary parses `argv[0]` and differs across macOS and Linux. Writing a small executable shell script makes the fake tool explicit and portable.

## Bad

```ts
import { symlinkSync } from "node:fs";

symlinkSync("/usr/bin/env", fakeGitPath);
```

## Good

```ts
import { writeFileSync } from "node:fs";

writeFileSync(fakeGitPath, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
```
