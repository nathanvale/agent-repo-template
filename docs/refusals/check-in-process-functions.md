# In-process functions refusals

`check:in-process-functions` requires that changed and added source files are exercised in-process in `.coverage/lcov.info` and that `recorded-hits/in-process-functions.json` only shrinks.

See [docs/in-process-functions.md](../in-process-functions.md) for the scope roots, the Bun `FNF`/`FNH` swap leak, and repair steps for each refusal (incomplete report, missing or malformed report, absent changed file, unhit function growth, new file with unhit functions, stale recorded entries, and a file that imports a story).
