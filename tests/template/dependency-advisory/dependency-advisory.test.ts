import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SpawnChild } from "../../../scripts/process-runner.ts";
import {
  type BunRun,
  dependencyAdvisoryChecks,
  runBun,
} from "../../../src/dependency-advisory/dependency-advisory.ts";
import {
  dependencyAdvisoryResults,
  type ProgramOutput,
  readAdvisoryReport,
  readDependencyPathReport,
} from "../../../src/dependency-advisory/report.ts";
import { doctor } from "../../../src/doctor/doctor.ts";
import { ownedFolders, writeExecutable } from "../../support/fixture-files.ts";

const fixtures = join(import.meta.dir, "../../fixtures/dependency-advisory");
const recordedAudit = readFileSync(
  join(fixtures, "advisory-report.json"),
  "utf8",
);
const recordedWhy = readFileSync(join(fixtures, "dependency-path.txt"), "utf8");

const registryRefused =
  "error: POST http://127.0.0.1:9/-/npm/v1/security/advisories/bulk - ConnectionRefused\n";

const doctorFolder = ownedFolders();

async function doctorAdvisories(bun: BunRun) {
  const { results } = await doctor(doctorFolder("advisory-doctor-"), bun);
  return results.filter(
    (result) =>
      result.check === "dependency-advisory" || result.check === "audit",
  );
}

function stubbedBun(
  answers: Readonly<Record<string, ProgramOutput>>,
  seen: string[] = [],
): BunRun {
  return (args) => {
    const key = args.join(" ");
    seen.push(key);
    const answer = answers[key];
    return answer === undefined
      ? Promise.reject(new Error(`unexpected bun ${key}`))
      : Promise.resolve(answer);
  };
}

const auditPrints: ProgramOutput = {
  stdout: recordedAudit,
  stderr: "",
  exitCode: 1,
};
const whyPrints: ProgramOutput = {
  stdout: recordedWhy,
  stderr: "",
  exitCode: 0,
};

function messages(findings: readonly { readonly message: string }[]) {
  return findings.map((finding) => finding.message);
}

describe("the Dependency advisory finding, from a recorded bun audit --json", () => {
  test("names eslint as the direct dependency that brings in the critical cross-spawn, with its repair", async () => {
    const seen: string[] = [];
    const { findings } = await dependencyAdvisoryChecks(
      stubbedBun(
        { "audit --json": auditPrints, "why cross-spawn": whyPrints },
        seen,
      ),
      "/repository",
    );
    expect(messages(findings)).toEqual([
      "cross-spawn 7.0.6 (critical) comes in through eslint. Repair: update eslint, or override cross-spawn to a patched version.",
    ]);
    expect(findings).toMatchObject([
      {
        kind: "advisory",
        packageName: "cross-spawn",
        severity: "critical",
        directDependency: false,
        bringsIn: ["eslint"],
        advisoryUrls: ["https://github.com/advisories/GHSA-ghv9-86vm-4v8m"],
      },
    ]);
    expect(seen).toEqual(["audit --json", "why cross-spawn"]);
  });

  test("runs bun why without --top, because --top stops one level up", async () => {
    const seen: string[] = [];
    await dependencyAdvisoryChecks(
      stubbedBun(
        { "audit --json": auditPrints, "why cross-spawn": whyPrints },
        seen,
      ),
      "/repository",
    );
    expect(seen.filter((call) => call.startsWith("why"))).toEqual([
      "why cross-spawn",
    ]);
  });

  test("names a package the project declares as a direct dependency", () => {
    const audit = readAdvisoryReport({
      stdout: `{"nanoid":[{"severity":"high","url":"u","vulnerable_versions":"<3.3.18"}]}`,
      stderr: "",
      exitCode: 1,
    });
    const findings = dependencyAdvisoryResults(audit, {
      nanoid: readDependencyPathReport({
        stdout: "nanoid@3.3.17\n  └─ dev project (requires 3.3.17)\n\n",
        stderr: "",
        exitCode: 0,
      }),
    });
    expect(messages(findings)).toEqual([
      "nanoid 3.3.17 (high) is a direct dependency. Repair: update nanoid to a patched version.",
    ]);
  });

  test("walks two levels, from which to cross-spawn to eslint, instead of naming the nearest dependent", () => {
    const audit = readAdvisoryReport({
      stdout: `{"which":[{"severity":"high","url":"u","vulnerable_versions":"<3.0.0"}]}`,
      stderr: "",
      exitCode: 1,
    });
    const tree = `which@2.0.2
  └─ cross-spawn@7.0.6 (requires ^2.0.1)
     └─ eslint@10.15.0 (requires ^7.0.6)
        └─ dev project (requires 10.15.0)

`;
    expect(
      messages(
        dependencyAdvisoryResults(audit, {
          which: readDependencyPathReport({
            stdout: tree,
            stderr: "",
            exitCode: 0,
          }),
        }),
      ),
    ).toEqual([
      "which 2.0.2 (high) comes in through eslint. Repair: update eslint, or override which to a patched version.",
    ]);
  });

  test("ignores moderate and low advisories, and stays quiet on a clean report", () => {
    const quiet = `{"a":[{"severity":"moderate","url":"u","vulnerable_versions":"*"}],"b":[{"severity":"low","url":"u","vulnerable_versions":"*"}]}`;
    for (const stdout of [quiet, "{}"])
      expect(
        dependencyAdvisoryResults(
          readAdvisoryReport({ stdout, stderr: "", exitCode: 0 }),
          {},
        ),
      ).toEqual([]);
  });
});

describe("a bun why that fails", () => {
  test("puts its cause in the finding, with a repair that runs it", async () => {
    const { findings } = await dependencyAdvisoryChecks(
      stubbedBun({
        "audit --json": auditPrints,
        "why cross-spawn": {
          stdout: "",
          stderr: "error: lockfile had changes, but lockfile is frozen\n",
          exitCode: 1,
        },
      }),
      "/repository",
    );
    expect(messages(findings)).toEqual([
      "cross-spawn (critical) is installed, but bun why cross-spawn failed: error: lockfile had changes, but lockfile is frozen. Repair: run bun why cross-spawn in the repository root to see the error, then update the dependency it names.",
    ]);
    expect(findings).toMatchObject([
      { whyCause: "error: lockfile had changes, but lockfile is frozen" },
    ]);
  });

  test("puts the cause of a bun that cannot start in the finding", async () => {
    const { findings } = await dependencyAdvisoryChecks(
      (args) =>
        args[0] === "audit"
          ? Promise.resolve(auditPrints)
          : Promise.reject(new Error("spawn failed")),
      "/repository",
    );
    expect(messages(findings)).toEqual([
      "cross-spawn (critical) is installed, but bun why cross-spawn failed: spawn failed. Repair: run bun why cross-spawn in the repository root to see the error, then update the dependency it names.",
    ]);
  });

  test("says it was stopped when bun why timed out with no output", async () => {
    const { findings } = await dependencyAdvisoryChecks(
      stubbedBun({
        "audit --json": auditPrints,
        "why cross-spawn": { stdout: "", stderr: "", exitCode: null },
      }),
      "/repository",
    );
    expect(messages(findings)).toEqual([
      "cross-spawn (critical) is installed, but bun why cross-spawn failed: bun why stopped before it finished (timed out or killed). Repair: run bun why cross-spawn in the repository root to see the error, then update the dependency it names.",
    ]);
  });

  test("a bun why that succeeds and names no project dependency says so", () => {
    const audit = readAdvisoryReport(auditPrints);
    expect(
      messages(
        dependencyAdvisoryResults(audit, {
          "cross-spawn": { kind: "read", trees: [] },
        }),
      ),
    ).toEqual([
      "cross-spawn (critical) is installed, but bun why names no direct dependency that brings it in. Repair: run bun why cross-spawn, then update the dependency it names.",
    ]);
  });
});

describe("the Doctor with no network", () => {
  test("reports audit unavailable as one warning with its cause and repair", async () => {
    const results = await doctorAdvisories(
      stubbedBun({
        "audit --json": { stdout: "", stderr: registryRefused, exitCode: 1 },
      }),
    );
    expect(results).toEqual([
      {
        status: "WARN",
        check: "audit",
        detail:
          "audit unavailable: bun audit could not run: error: POST http://127.0.0.1:9/-/npm/v1/security/advisories/bulk - ConnectionRefused. Repair: run bun audit in the repository root to see the error (offline: check the connection to the npm registry), then run bun run doctor again.",
      },
    ]);
  });

  test("turns a bun that cannot start into the same warning instead of a crash", async () => {
    const results = await doctorAdvisories(() =>
      Promise.reject(new Error("spawn failed")),
    );
    expect(results).toMatchObject([{ status: "WARN", check: "audit" }]);
    expect(results[0]?.detail).toStartWith(
      "audit unavailable: bun audit could not run: spawn failed.",
    );
  });
});

describe("the Doctor with a recorded advisory", () => {
  test("warns on each advisory and never fails the checkout", async () => {
    const results = await doctorAdvisories(
      stubbedBun({ "audit --json": auditPrints, "why cross-spawn": whyPrints }),
    );
    expect(results).toEqual([
      {
        status: "WARN",
        check: "dependency-advisory",
        detail:
          "cross-spawn 7.0.6 (critical) comes in through eslint. Repair: update eslint, or override cross-spawn to a patched version.",
      },
    ]);
  });

  test("reports ok when the audit finds nothing high or critical", async () => {
    const results = await doctorAdvisories(
      stubbedBun({ "audit --json": { stdout: "{}", stderr: "", exitCode: 0 } }),
    );
    expect(results).toEqual([
      {
        status: "ok",
        check: "dependency-advisory",
        detail: "bun audit reports no high or critical advisory.",
      },
    ]);
  });
});

describe("the Bun runner", () => {
  const folder = ownedFolders();

  test("runs bun in the repository root and returns what it printed", async () => {
    const root = folder("advisory-runner-");
    const ran = await runBun(root)(["audit", "--json"]);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(1);
    expect(ran.stderr).toContain(
      `No package.json was found for directory "${root}"`,
    );
  });

  test("stops a bun that outlives its limit and reports it as stopped, not as an exit code", async () => {
    const root = folder("advisory-runner-");
    const slow = writeExecutable(root, "slow-bun", "sleep 3");
    const started = performance.now();
    const ran = await runBun(root, {
      executable: slow,
      limitMilliseconds: 300,
    })(["audit"]);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBeNull();
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  test("drops what a stopped bun had printed, so a half-printed answer is never read as a cause", async () => {
    const root = folder("advisory-runner-");
    const slow = writeExecutable(
      root,
      "slow-bun",
      'printf "cross-spawn@7.0.6\\n"; printf "{" >&2; sleep 3',
    );
    const ran = await runBun(root, {
      executable: slow,
      limitMilliseconds: 300,
    })(["why", "cross-spawn"]);
    expect(ran).toEqual({ stdout: "", stderr: "", exitCode: null });
    expect(readDependencyPathReport(ran)).toMatchObject({
      kind: "unread",
      cause: "bun why stopped before it finished (timed out or killed)",
    });
  });

  test("turns a stream-error outcome with JSON stdout into an unread audit report instead of a clean pass", async () => {
    const encoder = new TextEncoder();
    const spawnWithStreamError = (
      failingStream: "stdout" | "stderr",
      errorMessage: string,
    ): SpawnChild => {
      return () => {
        const stdout = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode("{}"));
            if (failingStream === "stdout")
              controller.error(new Error(errorMessage));
            else controller.close();
          },
        });
        const stderr = new ReadableStream<Uint8Array>({
          start(controller) {
            if (failingStream === "stderr")
              controller.error(new Error(errorMessage));
            else controller.close();
          },
        });
        return {
          pid: 999_999,
          stdout,
          stderr,
          exited: Promise.resolve(0),
          signalCode: null,
          kill: () => {},
        };
      };
    };

    for (const failingStream of ["stderr", "stdout"] as const) {
      const errorMessage = `broken ${failingStream} pipe`;
      const { findings } = await dependencyAdvisoryChecks(
        runBun("/repository", {
          spawn: spawnWithStreamError(failingStream, errorMessage),
        }),
        "/repository",
      );
      expect(findings).toEqual([
        {
          kind: "audit-unavailable",
          cause: `failed while reading ${failingStream}: ${errorMessage}. Repair: rerun; if it repeats, check what holds or closes the child's pipes.`,
          message: `audit unavailable: bun audit could not run: failed while reading ${failingStream}: ${errorMessage}. Repair: rerun; if it repeats, check what holds or closes the child's pipes.. Repair: run bun audit in the repository root to see the error (offline: check the connection to the npm registry), then run bun run doctor again.`,
        },
      ]);
    }
  });
});
