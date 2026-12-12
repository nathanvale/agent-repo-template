---
"bun-typescript-template": patch
---

The Fallow gate sets its SIGINT, SIGTERM and SIGHUP listeners before it starts Fallow, so a signal that reaches the gate while Fallow is starting now stops Fallow's process group and exits 130, 143 or 129, instead of ending the gate and leaving Fallow running.

Action: Run Template upgrade to take the updated `scripts/fallow-process.ts`.
