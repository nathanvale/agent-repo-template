---
"bun-typescript-template": minor
---

Bootstrap takes `--front-door-package packages/NAME` and then writes a Workspace repository: the Front door package at that folder, beside `packages/test-support` and `packages/repository-checks`, with the kernel kept in the root `dependencies` through one root catalog entry. The template's Path map moves the one-package files to their workspace paths and its Overlay adds the workspace files. Without the option, Bootstrap writes the same one-package repository as before. The stamp records the Layout of a Workspace repository, and `upgrade plan` regenerates both trees with that Front door package. A value outside `packages/`, with more than one folder name, or naming a folder the template writes is refused with exit 2 and nothing written.

Action: None for an existing generated repository; its stamp has no Layout, so the Template upgrade keeps treating it as one package.
