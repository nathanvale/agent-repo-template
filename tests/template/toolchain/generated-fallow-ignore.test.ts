import {
  REPOSITORY_CHECK_FILES,
  REPOSITORY_SETTINGS_FILES,
} from "../../support/recipe-copies.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");

test("the generated Fallow ignore list names only the starter kit's own rule files and shared check scripts, each by exact path, so a repository's own file is never hidden from its health check", () => {
  const settings = JSON.parse(
    readFileSync(
      join(ROOT, "generated-repository/settings/.fallowrc.json"),
      "utf8",
    ),
  ) as { ignorePatterns?: unknown };
  expect(settings.ignorePatterns).toEqual([
    "config/agent-lint-format.mjs",
    "config/anti-slop-bindings.mjs",
    "config/anti-slop-rules.mjs",
    "config/anti-slop-type-rules.mjs",
    "config/comment-markers.mjs",
    "config/entry-rules.mjs",
    "config/expect-rules.mjs",
    "config/git-environment-rules.mjs",
    "config/kernel-test-rules.mjs",
    "config/payload-rules.mjs",
    "config/platform-rules.mjs",
    "config/process-runner-only.mjs",
    "config/rule-docs.mjs",
    "config/template-rules.mjs",
    "config/test-api-rules.mjs",
    "config/test-rules.mjs",
    "config/value-origin.mjs",
    "scripts/rewrites/expect-messages.ts",
    "scripts/root-file.ts",
    "scripts/branch-changes.ts",
    "scripts/bounded-git.ts",
    "scripts/strict-text.ts",
    "scripts/check-in-process-functions.ts",
    "scripts/in-process-functions-report.ts",
    "scripts/check-recorded-health-sizes.ts",
    "scripts/recorded-health-growth.ts",
    "scripts/recorded-hit-keys.ts",
    "scripts/recorded-hits-git.ts",
    "scripts/recorded-hits-json.ts",
    "scripts/fallow-health-at-base-settings.ts",
    "scripts/toolchain-catalog.ts",
    "scripts/toolchain-files.ts",
    "scripts/prose-gate.ts",
    "scripts/generated-files.ts",
    ...REPOSITORY_CHECK_FILES.filter(
      (file) => file !== "check-file-size.ts",
    ).map((file) => `scripts/${file}`),
    "scripts/repo-settings.ts",
    ...REPOSITORY_SETTINGS_FILES.map(
      (file) => `scripts/repository-settings/${file}`,
    ),
  ]);
  for (const pattern of settings.ignorePatterns as string[])
    expect(pattern).not.toMatch(/[*?[\]{}!]/);
});
