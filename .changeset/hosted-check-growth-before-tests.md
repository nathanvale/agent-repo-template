---
"bun-typescript-template": patch
---

The generated Hosted check runs the Fallow recorded-hits growth step (`bun run check:branch`) before build and test, and its check job stops at 15 minutes instead of 10. Across 16 successful Wiki Core check jobs on 12 December 2026 the job took 6 min 16 s to 9 min 41 s, with build and test up to 8 min 10 s; runs 48959857834 and 48976085787 were cancelled at 10 minutes, 28 seconds into the growth step.

Action: Run Template upgrade to update `.github/workflows/ci.yml`.
