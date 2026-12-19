---
"bun-typescript-template": patch
---

`check:toolchain`, `build:bundles` and the scripts that read through `scripts/root-file.ts` now refuse a FIFO with no writer as "not a regular file" at once. Before, opening one for reading waited forever for a writer, so the check hung. `check:toolchain`'s Bun version drift scan names a file whose type cannot be read (for example, a folder that can be listed but not searched) as "its file type cannot be read (EACCES)", not as a symbolic link. In the Hosted check, the dropped-tests step now searches up to the 1000 newest finished main runs for an earlier main commit with test reports, not 50, and warns how many runs it searched when it finds none.
