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
  git,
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
  if [ -n "$STUB_PLAN_FAILURE" ]; then
    printf '%s' "$STUB_PLAN_FAILURE"
    exit 2
  fi
  tests=$(sed -n 's/^+reaches //p' "$changes" | awk '{ sum += $1 } END { print sum + 0 }')
  sed -n 's#^+++ b/##p' "$changes" | jq -R . | jq -s --argjson tests "$tests" '{test_files: [range($tests)], mutants: map({file: .})}'
  exit 0
fi
printf '%s\\n' "$*" > "$STUB_LOG"
sed -n 's#^+++ b/##p' "$changes" > "$STUB_LOG.files"
cp "$changes" "$STUB_LOG.diff"
if [ "$STUB_FAILURE" = "silent" ]; then exit "$STUB_SILENT_EXIT"; fi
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

function mutationJob(path: string) {
  const text = readFileSync(join(templateRoot, path), "utf8");
  const job = record(record(record(Bun.YAML.parse(text)).jobs).mutation);
  const step = (Array.isArray(job.steps) ? job.steps : [])
    .map(record)
    .find((own) => String(own.name).startsWith("Mutate the code"));
  if (step === undefined || typeof step.run !== "string")
    throw new Error(`${path} has no mutation step`);
  return {
    run: step.run,
    limitMinutes: Number(job["timeout-minutes"]),
    maxTestFiles: String(record(step.env).MAX_TEST_FILES),
  };
}

function minutesOf(command: string, option: string): number {
  return Number(new RegExp(`${option} (\\d+)m`).exec(command)?.[1]);
}

type Failure = {
  readonly plan?: string;
  readonly run?: string;
  readonly silentExit?: string;
};

async function mutate(
  path: string,
  changed: Record<string, string>,
  failure: Failure = {},
  earlier: Record<string, string> = {},
) {
  const job = mutationJob(path);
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
  const { sha: base } = commitIn(repo, "base", {
    "README.md": "base\n",
    ...earlier,
  });
  for (const old of Object.keys(earlier)) git(repo, "rm", "--quiet", "--", old);
  commitIn(repo, "head", changed);
  const result = await spawnBounded(["bash", "-e", "-c", job.run], {
    cwd: repo,
    env: {
      ...inherited(),
      ...gitEnv,
      RUNNER_TEMP: root,
      GITHUB_STEP_SUMMARY: summary,
      SINCE: base,
      MAX_MUTANTS: "300",
      MAX_TEST_FILES: job.maxTestFiles,
      STUB_LOG: log,
      STUB_FAILURE: failure.run ?? "",
      STUB_PLAN_FAILURE: failure.plan ?? "",
      STUB_SILENT_EXIT: failure.silentExit ?? "137",
    },
    processGroup: true,
  });
  const read = (file: string) =>
    existsSync(file) ? readFileSync(file, "utf8") : "";
  return {
    ...result,
    summary: read(summary),
    command: read(log),
    diff: read(`${log}.diff`),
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

  const answer =
    '{"error":true,"message":"the companion did not answer","help":"pass --setup-timeout"}';
  test.each([
    ["the run", { run: answer }],
    ["the plan", { plan: answer }],
  ])(
    "when Fallow fails in %s, the step fails and its log names the cause and the Repair",
    async (_, failure) => {
      const result = await mutate(path, { "src/a.ts": "reaches 1\n" }, failure);
      expect(result.exit).toBe(2);
      expect(result.stdout).toContain(
        "::error::Mutation run: the companion did not answer. Repair: pass --setup-timeout.",
      );
    },
    processWatchdog(1),
  );

  test.each(["137", "0"])(
    "when Fallow ends with exit %s and no report, the step fails and its log names a Repair",
    async (silentExit) => {
      const result = await mutate(
        path,
        { "src/a.ts": "reaches 1\n" },
        { run: "silent", silentExit },
      );
      expect(result.exit).toBe(2);
      expect(result.stdout).toContain("wrote no JSON report. Repair:");
    },
    processWatchdog(1),
  );

  test(
    "past the limit, a renamed file is still compared with its old path",
    async () => {
      const body = Array.from({ length: 30 }, (_, i) => `line ${i}\n`).join("");
      const result = await mutate(
        path,
        { "src/new.ts": `${body}reaches 5\n`, "src/wide.ts": "reaches 386\n" },
        {},
        { "src/old.ts": body },
      );
      expect(result.exit).toBe(0);
      expect(result.files).toEqual(["src/new.ts"]);
      expect(result.diff).toContain("rename from src/old.ts");
      expect(result.diff).not.toContain("+line 0");
    },
    processWatchdog(1),
  );

  test("the warm-up gets far more than Fallow's 2 minutes, the mutants get time after it, and both fit the job", () => {
    const { run, limitMinutes, maxTestFiles } = mutationJob(path);
    const warmUp = minutesOf(run, "--setup-timeout");
    const wholeRun = minutesOf(run, "--time-budget");
    expect(warmUp).toBeGreaterThanOrEqual(20);
    expect(wholeRun).toBeGreaterThanOrEqual(warmUp + 20);
    expect(limitMinutes).toBeGreaterThanOrEqual(wholeRun + 10);
    expect(Number(maxTestFiles)).toBeLessThanOrEqual(100);
  });
});
