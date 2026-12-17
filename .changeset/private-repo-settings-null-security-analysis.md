---
"bun-typescript-template": patch
---

Allow repo-settings to plan and apply on private repositories where GitHub returns security_and_analysis as null for an admin account, emitting a warning and omitting security_and_analysis from repository PATCH writes while keeping strict unreadable-field refusals for public, non-admin, and malformed responses.
