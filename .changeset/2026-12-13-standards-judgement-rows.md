---
"bun-typescript-template": minor
---

The `CODING_STANDARDS.md` Marked block keeps only the judgement rules no gate covers (T1, T5 and T6). T2 (merge-base comparison, held by the Fallow audit), T3 (glossary names, held by the Names check), T4 (refusals name a Repair, held by the installed kernel's refusal contract) and T7 (squash merge and commit-style titles, held by the repository settings and the Hosted check) are removed, and the source review instructions no longer cite T4.

Action: Run the Template upgrade to take the shorter block; `check:standards-block` then accepts it. Repository citations of T2, T3, T4 or T7 now point at a gate, not a rule row.
