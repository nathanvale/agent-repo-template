---
"bun-typescript-template": patch
---

`scripts/build-bundles.ts` can now make a bundle that runs by its own path, as the old `build-skill-clis.ts` could. A `package.json` `bundles` entry may be an object, `{ "entry": "<folder>/src/<name>.ts", "executable": true }`, in place of the entry path. `build:bundles` then writes `#!/usr/bin/env bun` as the bundle's first line, before Bun's `// @bun` pragma and the kernel stamp, and sets the file mode to 755. `check:bundles` refuses `bundle_stale` naming `<output> (not executable)` when the bytes match but the file has lost its owner execute bit. A plain string entry builds as before, and its mode is left alone.

Action: A repository whose old builder marked a bundle `executable: true` (skills-private's `agent-browser-provider.mjs`) writes that bundle's entry as `{ "entry": "<its .ts entry>", "executable": true }`, runs `bun run build:bundles`, and commits the rewritten bundle and its mode. Other repositories need nothing.
