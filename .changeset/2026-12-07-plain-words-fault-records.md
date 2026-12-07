---
"bun-typescript-template": patch
---

The names check's plain-words reader now skips per-record planted fault files under tests/planted-faults/fault-records/, as it already skips planted fault patches.

Action: None. Generated repositories carry no planted faults; the shipped scripts/plain-words.ts changes on the next Template upgrade with no effect.
