---
"bun-typescript-template": patch
---

`build:bundles` and `check:bundles` now name why an existing bundle could not be read: over the 64 MiB limit, a symbolic link, a linked folder, a file where a folder should be, or a hard link. Before this, most of these were called "not a regular file".

An entry that builds to more than 64 MiB is now refused with exit code 2 before any bundle is written. Before this, `build:bundles` wrote it, and every later run refused it.

Action: None.
