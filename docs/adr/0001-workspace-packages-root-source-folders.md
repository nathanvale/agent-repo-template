# Use workspace packages instead of floating root source folders

When a generated repository needs multiple source trees beyond `src/`, it should adopt the template's Workspace repository layout under `packages/` rather than adding extra floating top-level folders alongside `src/`. Keeping additional source roots inside `packages/` gives Fallow boundary zones, Turborepo task graphs, and dependency ownership one predictable layout without per-repository exceptions to the root architecture rules.
