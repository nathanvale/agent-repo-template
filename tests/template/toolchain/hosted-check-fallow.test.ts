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

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();
const stepName = "Check Fallow recorded hits did not grow";

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null)
    throw new Error("expected a mapping");
  return Object.fromEntries(Object.entries(value));
}

function workflow(path: string): Record<string, unknown> {
  return record(Bun.YAML.parse(readFileSync(join(repository, path), "utf8")));
}

function growthStep(path: string): Record<string, unknown> {
  const jobs = record(workflow(path).jobs);
  const steps = Object.values(jobs).flatMap((job): unknown[] => {
    const own: unknown = record(job).steps;
    return Array.isArray(own) ? own : [];
  });
  const found = steps.map(record).find((step) => step.name === stepName);
  if (found === undefined) throw new Error(`${path} has no "${stepName}" step`);
  return found;
}

const variants = [
  {
    name: "template",
    path: ".github/workflows/ci.yml",
    command: ["run check:recorded-health-sizes -- --base"],
  },
  {
    name: "generated repository",
    path: "generated-repository/hosted-check/ci.yml",
    command: ["run check:branch"],
  },
] as const;

function stubbed(): {
  repo: string;
  baseSha: string;
  bin: string;
  log: string;
} {
  const root = folder("growth-step-");
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  const log = join(root, "bun.log");
  mkdirSync(repo, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "bun"),
    '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$STUB_BUN_LOG"\n',
  );
  chmodSync(join(bin, "bun"), 0o755);
  initRepository(repo);
  const { sha: baseSha } = commitIn(repo, "base", { "README.md": "base\n" });
  commitIn(repo, "head", { "README.md": "head\n" });
  return { repo, baseSha, bin, log };
}

function runStep(
  path: string,
  fixture: ReturnType<typeof stubbed>,
  eventName: string,
  base: string,
) {
  const run = growthStep(path).run;
  if (typeof run !== "string") throw new Error("the step has no run script");
  const env = {
    ...inherited(),
    ...gitEnv,
    BASE: base,
    EVENT_NAME: eventName,
    PATH: `${fixture.bin}:${inherited().PATH ?? ""}`,
    STUB_BUN_LOG: fixture.log,
  };
  return spawnBounded(["bash", "-e", "-c", run], {
    cwd: fixture.repo,
    env,
    processGroup: true,
  });
}

function ran(log: string): string[] {
  return existsSync(log)
    ? readFileSync(log, "utf8").split("\n").filter(Boolean)
    : [];
}

describe.each(variants)(
  "the Hosted check's growth step in the $name",
  ({ path, command }) => {
    test("the nightly run skips it", () => {
      expect(String(growthStep(path).if)).toContain(
        "github.event_name != 'schedule'",
      );
    });

    test(
      "a pull request whose base commit is missing fails with a Repair to fetch full history",
      async () => {
        const fixture = stubbed();
        const result = await runStep(
          path,
          fixture,
          "pull_request",
          "1".repeat(40),
        );
        expect(result.exit).toBe(1);
        expect(result.stdout).toContain("::error::");
        expect(result.stdout).toContain(
          "Repair: check out with fetch-depth: 0",
        );
        expect(ran(fixture.log)).toEqual([]);
      },
      processWatchdog(1),
    );

    test(
      "a push with no earlier commit skips with a notice",
      async () => {
        const fixture = stubbed();
        const result = await runStep(path, fixture, "push", "0".repeat(40));
        expect(result.exit).toBe(0);
        expect(result.stdout).toContain("::notice::");
        expect(ran(fixture.log)).toEqual([]);
      },
      processWatchdog(1),
    );

    test(
      "a push with an earlier commit passes that commit as the base",
      async () => {
        const fixture = stubbed();
        const result = await runStep(path, fixture, "push", fixture.baseSha);
        expect(result.exit).toBe(0);
        expect(ran(fixture.log)).toHaveLength(command.length);
        for (const [index, line] of command.entries())
          expect(ran(fixture.log)[index]).toStartWith(line);
        expect(ran(fixture.log).join(" ")).not.toContain(
          "--fail-on-baseline-growth",
        );
        if (path.startsWith(".github"))
          expect(ran(fixture.log).join(" ")).toContain(
            `--base ${fixture.baseSha}`,
          );
      },
      processWatchdog(1),
    );
  },
);

describe("the template's Hosted check", () => {
  const steps = (): Record<string, unknown>[] =>
    Object.values(record(workflow(".github/workflows/ci.yml").jobs)).flatMap(
      (job) => {
        const own = record(job).steps;
        return Array.isArray(own) ? own.map(record) : [];
      },
    );

  test("runs the full run, the stale entry check and the gate against the merge base", () => {
    const runs = steps().map((step) => String(step.run));
    expect(runs).toContain("bun run --silent quality:fallow");
    expect(runs).toContain("bun run --silent quality:fallow:prune-check");
    expect(runs).toContain("bun run --silent quality:fallow:gate");
  });
});

describe.each([
  ".github/workflows/mutation.yml",
  "generated-repository/hosted-check/mutation.yml",
])("the nightly Mutation run in %s", (path) => {
  const text = readFileSync(join(repository, path), "utf8");

  test("runs on a schedule and on demand, and reads only", () => {
    const on = record(workflow(path).on);
    expect(on).toHaveProperty("schedule");
    expect(on).toHaveProperty("workflow_dispatch");
    expect(record(workflow(path).permissions)).toEqual({ contents: "read" });
  });

  test("reports and never gates", () => {
    expect(text).toContain("fallow mutation --changed-since");
    expect(text).toContain("report only, never a gate");
    expect(text).not.toContain("--fail-on");
    expect(text).not.toContain("--min-score");
  });
});
