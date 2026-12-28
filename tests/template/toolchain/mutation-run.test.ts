import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commitIn,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const templateRoot = join(import.meta.dir, "../../..");
const folder = ownedFolders();
const stubFallow = `#!/usr/bin/env bash
previous=""
for word in "$@"; do
  if [ "$previous" = "--diff-file" ]; then changes=$word; fi
  previous=$word
done
if [ "$2" = "--plan" ]; then
  tests=$(sed -n 's/^+reaches //p' "$changes" | awk '{ sum += $1 } END { print sum + 0 }')
  sed -n 's#^+++ b/##p' "$changes" | jq -R . | jq -s --argjson tests "$tests" '{test_files: [range($tests)], mutants: map({file: .})}'
  exit 0
fi
printf '%s\\n' "$*" > "$STUB_LOG"
sed -n 's#^+++ b/##p' "$changes" > "$STUB_LOG.files"
if [ -n "$STUB_FAILURE" ]; then
  printf '%s' "$STUB_FAILURE"
  exit 2
fi
printf '{"completion":{"status":"complete"},"summary":{"counts":{"killed":7}},"mutants":[]}'
`;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null)
    throw new Error("expected a mapping");
  return Object.fromEntries(Object.entries(value));
}

function mutationScript(path: string): string {
  const text = readFileSync(join(templateRoot, path), "utf8");
  const { steps } = record(record(record(Bun.YAML.parse(text)).jobs).mutation);
  const run = (Array.isArray(steps) ? steps : [])
    .map(record)
    .find((step) => String(step.name).startsWith("Mutate the code"))?.run;
  if (typeof run !== "string") throw new Error(`${path} has no mutation step`);
  return run;
}

async function mutate(
  path: string,
  changed: Record<string, string>,
  failure = "",
) {
  const root = folder("mutation-run-");
  const repo = join(root, "repo");
  const bin = join(repo, "node_modules/.bin");
  const log = join(root, "fallow.log");
  const summary = join(root, "summary.md");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "fallow"), stubFallow);
  chmodSync(join(bin, "fallow"), 0o755);
  writeFileSync(summary, "");
  initRepository(repo);
  const { sha: base } = commitIn(repo, "base", { "README.md": "base\n" });
  commitIn(repo, "head", changed);
  const result = await spawnBounded(
    ["bash", "-e", "-c", mutationScript(path)],
    {
      cwd: repo,
      env: {
        ...inherited(),
        ...gitEnv,
        RUNNER_TEMP: root,
        GITHUB_STEP_SUMMARY: summary,
        SINCE: base,
        MAX_MUTANTS: "300",
        MAX_TEST_FILES: "100",
        STUB_LOG: log,
        STUB_FAILURE: failure,
      },
      processGroup: true,
    },
  );
  const read = (file: string) =>
    existsSync(file) ? readFileSync(file, "utf8") : "";
  return {
    ...result,
    summary: read(summary),
    command: read(log),
    files: read(`${log}.files`).split("\n").filter(Boolean),
  };
}

describe.each([
  ".github/workflows/mutation.yml",
  "generated-repository/hosted-check/mutation.yml",
])("the Mutation run step in %s", (path) => {
  test(
    "a changed file that needs too many test files is named in the report and left out, and the rest are mutated",
    async () => {
      const result = await mutate(path, {
        "src/a.ts": "reaches 60\n",
        "src/b.ts": "reaches 386\n",
        "src/c.ts": "reaches 40\n",
      });
      expect(result.stderr).toBe("");
      expect(result.exit).toBe(0);
      expect(result.files).toEqual(["src/a.ts", "src/c.ts"]);
      expect(result.summary).toContain("- `src/b.ts`");
      expect(result.summary).not.toContain("- `src/a.ts`");
      expect(result.summary).toContain("Status: complete");
    },
    processWatchdog(1),
  );

  test(
    "changes within the limit are all mutated and none is reported as left out",
    async () => {
      const result = await mutate(path, {
        "src/a.ts": "reaches 60\n",
        "src/c.ts": "reaches 40\n",
      });
      expect(result.exit).toBe(0);
      expect(result.files).toEqual(["src/a.ts", "src/c.ts"]);
      expect(result.summary).not.toContain("did not mutate");
      expect(result.command).toContain("--setup-timeout");
    },
    processWatchdog(1),
  );

  test(
    "when every changed file needs too many test files, the run passes and names each",
    async () => {
      const result = await mutate(path, { "src/b.ts": "reaches 386\n" });
      expect(result.exit).toBe(0);
      expect(result.command).toBe("");
      expect(result.summary).toContain("- `src/b.ts`");
      expect(result.summary).toContain(
        "No other changed file has code to mutate.",
      );
    },
    processWatchdog(1),
  );

  test(
    "when Fallow fails, the step fails and its log names the cause and the Repair",
    async () => {
      const result = await mutate(
        path,
        { "src/a.ts": "reaches 1\n" },
        '{"error":true,"message":"the companion did not answer","help":"pass --setup-timeout"}',
      );
      expect(result.exit).toBe(2);
      expect(result.stdout).toContain(
        "::error::Mutation run: the companion did not answer. Repair: pass --setup-timeout.",
      );
    },
    processWatchdog(1),
  );
});
