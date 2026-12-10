---
"bun-typescript-template": minor
---

The kernel Pin resolver moves to the copied check file `scripts/kernel-pin.ts`, and `bun run check:bundles`, the shipped Pointer skill test (`tests/pointer-skills.test.ts`) and the Template upgrade gate read the kernel Pin through it. A `catalog:`, `catalog:default` or `catalog:<name>` Pin now resolves through the root manifest's catalog, so a Workspace repository's catalog Pin passes when its entry names a full 40-character commit. `catalog:default`, a blank catalog name and a `catalogs.default` entry resolve like `catalog:`; a `catalogs` or `catalogs.default` that is not an object is refused. A non-commit or missing catalog entry is refused naming that entry, and the kernel listed in both `catalog` and `catalogs.default` is refused, as Bun refuses it. A direct Pin in `dependencies` that names a full 40-character commit behaves as before; a specifier with nothing before its `#`, or with two `#`, is now refused, as the upgrade inputs already refused it.

Action: Run the Template upgrade; it copies `scripts/kernel-pin.ts`. A repository that pins the kernel in `dependencies` needs nothing else.
