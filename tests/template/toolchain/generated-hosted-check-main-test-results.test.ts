import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  commitIn,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const folder = ownedFolders();

const STEP = "Check that no changed test file lost tests against main";
const WORKFLOWS = [
  "generated-repository/hosted-check/ci.yml",
  "generated-repository/overlay/.github/workflows/hosted-check.yml",
] as const;

function stepRun(workflow: string): string {
  const parsed: unknown = Bun.YAML.parse(readFileSync(workflow, "utf8"));
  const steps: unknown = Reflect.get(
    Object(Reflect.get(Object(Reflect.get(Object(parsed), "jobs")), "check")),
    "steps",
  );
  const step: unknown = Array.isArray(steps)
    ? steps.find((each: unknown) => Reflect.get(Object(each), "name") === STEP)
    : undefined;
  const run: unknown = Reflect.get(Object(step), "run");
  if (typeof run !== "string") throw new Error(`${workflow} has no "${STEP}"`);
  return run;
}

type Fixture = {
  readonly repo: string;
  readonly bin: string;
  readonly results: string;
  readonly bunLog: string;
  readonly shas: Readonly<
    Record<"passed" | "older" | "failed" | "later", string>
  >;
};

function fixture(): Fixture {
  const root = folder("main-test-results-");
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  mkdirSync(repo);
  mkdirSync(bin);
  initRepository(repo);
  const older = commitIn(repo, "older main", { "a.txt": "1\n" }).sha;
  const passed = commitIn(repo, "main that passed", { "a.txt": "2\n" }).sha;
  const failed = commitIn(repo, "main that failed early", {
    "a.txt": "3\n",
  }).sha;
  const later = commitIn(repo, "main after the base", { "a.txt": "4\n" }).sha;
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/bin/sh",
      'if [ "$1 $2" = "run list" ]; then',
      '  limit=""; previous=""; for arg in "$@"; do [ "$previous" = "--limit" ] && limit=$arg; previous=$arg; done',
      '  case " $* " in *" --commit "*) echo 300 ;; *) printf "%s\\n" "$RUNS" | head -n "$limit" ;; esac',
      "  exit 0",
      "fi",
      'if [ "$1 $2" = "run download" ]; then',
      '  case " $ARTIFACT_RUNS " in *" $3 "*) ;; *) echo "no artifact matches any of the names or patterns provided" >&2; exit 1 ;; esac',
      '  printf "counts from run %s\\n" "$3" > "$7/junit.xml"',
      "  exit 0",
      "fi",
      "exit 2",
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(bin, "bun"),
    '#!/bin/sh\ncat "$MAIN_TEST_RESULTS/junit.xml" >> "$BUN_LOG" 2>/dev/null || echo "no main reports" >> "$BUN_LOG"; echo "counts commit: ${MAIN_COUNTS_COMMIT:-none}" >> "$BUN_LOG"\n',
  );
  chmodSync(join(bin, "gh"), 0o755);
  chmodSync(join(bin, "bun"), 0o755);
  return {
    repo,
    bin,
    results: join(root, "main-test-results"),
    bunLog: join(root, "bun.log"),
    shas: { passed, older, failed, later },
  };
}

async function runStep(
  workflow: string,
  at: Fixture,
  artifactRuns: readonly string[],
  newerRuns: readonly string[] = [`400:${at.shas.later}`],
) {
  const env = inherited();
  const result = await spawnBounded(["bash", "-e", "-c", stepRun(workflow)], {
    cwd: at.repo,
    env: {
      ...env,
      ...gitEnv,
      PATH: `${at.bin}:${env.PATH ?? ""}`,
      BASE: at.shas.failed,
      MAIN_TEST_RESULTS: at.results,
      WORKFLOW: "Hosted check",
      RUNS: [
        ...newerRuns,
        `300:${at.shas.failed}`,
        `200:${at.shas.passed}`,
        `100:${at.shas.older}`,
      ].join("\n"),
      ARTIFACT_RUNS: artifactRuns.join(" "),
      BUN_LOG: at.bunLog,
    },
    processGroup: true,
  });
  return { ...result, counted: readFileSync(at.bunLog, "utf8") };
}

test.each(WORKFLOWS)(
  "%s: when main's run for the base failed before uploading test reports, the dropped-tests step counts from the newest earlier main commit with reports and names it",
  async (workflow) => {
    const at = fixture();
    const result = await runStep(workflow, at, ["400", "200", "100"]);
    expect(result.exit).toBe(0);
    expect(result.counted).toBe(
      `counts from run 200\ncounts commit: ${at.shas.passed}\n`,
    );
    expect(result.stdout).toContain(
      `::notice::Main's test counts come from ${at.shas.passed} (run 200), the newest main commit before ${at.shas.failed} with a test-results artifact; test files main changed after it are not compared.`,
    );
  },
  processWatchdog(2),
);

test.each(WORKFLOWS)(
  "%s: with no earlier main reports either, the dropped-tests step still runs the count check, which refuses a missing count",
  async (workflow) => {
    const at = fixture();
    const result = await runStep(workflow, at, ["400"]);
    expect(result.exit).toBe(0);
    expect(result.counted).toBe("no main reports\ncounts commit: none\n");
    expect(result.stdout).not.toContain("::notice::");
    expect(result.stdout).toContain(
      `::warning::Searched the 4 newest finished main push runs (at most 1000; the oldest is run 100 at ${at.shas.older}) and none before ${at.shas.failed} has a test-results artifact, so main's test counts stay unknown and check:test-counts refuses them.`,
    );
  },
  processWatchdog(2),
);

test.each(WORKFLOWS)(
  "%s: the dropped-tests step reaches an earlier main run with reports behind more than 50 newer main runs",
  async (workflow) => {
    const at = fixture();
    const newer = Array.from(
      { length: 60 },
      (_, index) => `${String(1000 + index)}:${at.shas.later}`,
    );
    const result = await runStep(workflow, at, ["200"], newer);
    expect(result.exit).toBe(0);
    expect(result.counted).toBe(
      `counts from run 200\ncounts commit: ${at.shas.passed}\n`,
    );
  },
  processWatchdog(2),
);
