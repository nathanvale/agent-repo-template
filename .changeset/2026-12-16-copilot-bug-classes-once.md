---
"bun-typescript-template": patch
---

The repository-wide Copilot instructions (`.github/copilot-instructions.md`) no longer repeat the four bug classes. They stay in the path-scoped `.github/instructions/src.instructions.md`, the one place they are kept. A test now holds the template's own Copilot instructions byte-equal to the copy Bootstrap ships.
