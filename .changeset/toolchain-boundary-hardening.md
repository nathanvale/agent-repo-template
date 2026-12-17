---
"bun-typescript-template": patch
---

Harden the toolchain verifier into a fail-closed boundary engine: enforce strict SemVer 2.0.0 lower and upper bounds (including upper-major prereleases and mise.toml pin bounds), eliminate TOCTOU and unbounded reads with O_NOFOLLOW bounded fatal-UTF-8 file reads, add D27 for malformed workflow YAML with cause-accurate Repair messages and generic D15 setup failure guidance, and harden mise subprocess probes with UTF-8 continuation trimming, clamped timeouts, process-group reaping, preserved signalCode, and blank-stdout rejection.
