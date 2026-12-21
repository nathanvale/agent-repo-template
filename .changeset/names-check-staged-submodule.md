---
"bun-typescript-template": patch
---

`check:names --staged` no longer reads a staged submodule as prose. Before this, adding or moving a submodule whose path ends in `.md` was refused as not staged, unless the submodule's commit also existed in the outer repository. The submodule's path is still judged as a name.

Action: None.
