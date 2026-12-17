# git-path-list-owner

Passing `"ls-files"`, `"ls-tree"`, or `"--name-only"` in an argument array outside `branch-changes.ts`.

## Why

Hand-rolled Git path-list invocations frequently omit `-z` or call `.trim()` on the whole output, which quotes non-ASCII paths, corrupts filenames containing newlines, or strips leading spaces from filenames. Routing path-list commands through `gitPathList` in `branch-changes.ts` enforces `-z`, strict UTF-8 decoding, and NUL-byte splitting without trimming.

`readdir` and `readdirSync` file names are intentionally excluded from this rule: this gate covers Git path lists only, and `readdir` returns strings unless `encoding: "buffer"` is passed (with APFS hiding non-UTF-8 names on macOS). Revisit if a finding shows non-UTF-8 directory entries escaping on Linux.

## Bad

```ts
const output = git("ls-files").trim().split("\n");
```

## Good

```ts
import { gitPathList } from "./branch-changes.ts";

const paths = gitPathList(git, ["ls-files"]);
```
