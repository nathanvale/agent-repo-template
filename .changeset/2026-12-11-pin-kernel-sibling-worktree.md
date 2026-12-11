---
"bun-typescript-template": patch
---

`pin verify`, `pin plan`, `pin move`, `pin report` and `kernel-trial` now find the default kernel repository from a linked worktree. The clone sits beside the repository's main checkout, which git names through the worktree's shared git folder, not beside the worktree at `<repo>/.worktrees/<name>`, so these commands no longer refuse with `DOMAIN_PIN_KERNEL_REPOSITORY_MISSING` there unless `--kernel` is given. A folder git does not hold, or whose git folder is not named `.git`, still uses the clone beside it. Bootstrap and the Template upgrade still also accept a clone beside the worktree itself. They no longer look beside the folder that holds a shared git folder with another name (such as a `.bare` layout); there they fetch the kernel into the kernel cache instead.

Action: Nothing to do by hand. The change is in the template's own commands; generated repositories do not carry them.
