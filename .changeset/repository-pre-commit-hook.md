---
"bun-typescript-template": minor
---

A generated repository can add its own pre-commit step without editing the template-owned `.githooks/pre-commit`: put it in `.githooks/repository-pre-commit`, an executable regular file the repository owns. The template hook runs it first, from the repository root. A non-zero exit stops the commit and names the hook and its exit code. After a zero exit, the template checks still run and can still refuse the commit. A `.githooks/repository-pre-commit` that is not executable, or is a folder or a symbolic link, stops the commit with its Repair; with none, the hook runs as before.

Action: if you added a step to `.githooks/pre-commit` by hand, move it into `.githooks/repository-pre-commit` when you take this upgrade, and drop its `Template-owned edit:` changeset line.
