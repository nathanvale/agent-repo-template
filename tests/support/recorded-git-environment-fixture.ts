import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const hardenedGitEnvironment = "0|1|0|1";

// Platform: a git on PATH that records the four hardening values each call received,
// then runs the real git.
export function recordedGitEnvironment(folder: string) {
  const record = join(folder, "git-environment.log");
  writeFileSync(record, "");
  writeFileSync(
    join(folder, "git"),
    `#!/bin/sh\nprintf '%s|%s|%s|%s %s\\n' "$GIT_OPTIONAL_LOCKS" "$GIT_NO_LAZY_FETCH" "$GIT_TERMINAL_PROMPT" "$GIT_NO_REPLACE_OBJECTS" "$*" >> '${record}'\nexec '${Bun.which("git")}' "$@"\n`,
    { mode: 0o755 },
  );
  return {
    path: `${folder}:${process.env.PATH ?? ""}`,
    calls: () =>
      readFileSync(record, "utf8")
        .split("\n")
        .filter((line) => line !== ""),
  };
}
