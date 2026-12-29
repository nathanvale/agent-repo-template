import {
  REPOSITORY_CHECK_FILES,
  REPOSITORY_SETTINGS_FILES,
} from "../../support/recipe-copies.ts";
import { PATH_MAP } from "../../../src/shared/recipe.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");

function ignoredIn(folder: string): string[] {
  const parsed: unknown = JSON.parse(
    readFileSync(
      join(ROOT, `generated-repository/${folder}/.fallowrc.json`),
      "utf8",
    ),
  );
  const patterns: unknown =
    typeof parsed === "object" && parsed !== null && "ignorePatterns" in parsed
      ? parsed.ignorePatterns
      : undefined;
  if (
    !Array.isArray(patterns) ||
    !patterns.every((pattern): pattern is string => typeof pattern === "string")
  )
    throw new Error(
      `generated-repository/${folder}/.fallowrc.json has no ignorePatterns list of strings. Repair: restore its ignorePatterns array.`,
    );
  return patterns;
}

test("the generated Fallow ignore list names only the starter kit's own rule files and shared check scripts, each by exact path, so a repository's own file is never hidden from its health check", () => {
  const ignored = ignoredIn("settings");
  expect(ignored).toEqual([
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
    "scripts/in-process-source-files.ts",
    "scripts/template-files.ts",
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
  for (const pattern of ignored) expect(pattern).not.toMatch(/[*?[\]{}!]/);
});

test("the Workspace Fallow ignore list names every file the generated list names, at its Workspace path, since the overlay replaces the whole list", () => {
  const overlay = ignoredIn("overlay");
  const missing = ignoredIn("settings")
    .map((pattern) => PATH_MAP.get(pattern) ?? pattern)
    .filter((pattern) => !overlay.includes(pattern));
  expect(missing).toEqual([]);
});
