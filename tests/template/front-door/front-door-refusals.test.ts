import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { commit, initRepository } from "../../support/git-fixture.ts";
import {
  kernelEntries,
  kernelRepository,
} from "../../support/kernel-repository-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { toolEnv } from "../../support/tool-env.ts";
import { runFrontDoor, writeCorruptStateStore } from "./front-door-fixture.ts";

function runFaultReplayScript(args: readonly string[]) {
  const ran = Bun.spawnSync(
    [process.execPath, "run", "--silent", "fault-replay", ...args],
    {
      cwd: ROOT,
      env: toolEnv(),
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    },
  );
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
  };
}

test("fault-replay refuses four or more positional ids with --id in the repair and accepts them via repeatable --id", () => {
  for (const count of [4, 5, 6]) {
    const ids = Array.from({ length: count }, (_, index) => `x${index + 1}`);
    const refused = runFaultReplayScript([...ids, "--json"]);
    expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(2);
    const body: unknown = JSON.parse(refused.stdout);
    const result: unknown = Reflect.get(Object(body), "result");
    expect(result).toMatchObject({
      causeCode: "USAGE_INVALID_INVOCATION",
      outcome: "refused",
      exitCode: 2,
    });
    const repairAction = String(Reflect.get(Object(result), "repairAction"));
    expect(repairAction).toContain("--id");
    expect(repairAction).toContain("bun run fault-replay --id");
  }
  const repeated = runFaultReplayScript([
    "--id",
    "x1",
    "--id",
    "x2",
    "--id",
    "x3",
    "--id",
    "x4",
  ]);
  expect(repeated.exitCode, `${repeated.stderr}${repeated.stdout}`).toBe(3);
  expect(repeated.stderr).toContain("DOMAIN_FAULT_REPLAY_UNKNOWN_ID");
  expect(repeated.stderr).toContain("x1, x2, x3, x4");
});

test("fault-replay run accepts four or more ids via repeatable --id and refuses combining --id with --changed-since", () => {
  const scratch = testFolder("front-door-fault-replay-ids-");
  try {
    mkdirSync(join(scratch, "tests", "planted-faults", "fault-records"), {
      recursive: true,
    });
    writeFileSync(
      join(
        scratch,
        "tests",
        "planted-faults",
        "fault-records",
        "known-fault.json",
      ),
      JSON.stringify({
        id: "known-fault",
        patch: "tests/planted-faults/patches/known.patch",
        testFile: "tests/known.test.ts",
        title: "known",
        source: "fixture",
      }),
    );
    writeFileSync(join(scratch, "tests", "known.test.ts"), "");
    const fourIds = runFrontDoor([
      "fault-replay",
      "run",
      "--id",
      "missing-one",
      "--id",
      "missing-two",
      "--id",
      "missing-three",
      "--id",
      "missing-four",
      "--root",
      scratch,
      "--json",
    ]);
    expect(fourIds.exitCode, `${fourIds.stderr}${fourIds.stdout}`).toBe(3);
    expect(
      Reflect.get(Object(JSON.parse(fourIds.stdout)), "result"),
    ).toMatchObject({
      causeCode: "DOMAIN_FAULT_REPLAY_UNKNOWN_ID",
      outcome: "refused",
    });
    expect(
      String(Reflect.get(Object(JSON.parse(fourIds.stdout)), "message")),
    ).toContain("missing-four");
    const conflict = runFrontDoor([
      "fault-replay",
      "run",
      "--id",
      "missing-one",
      "--changed-since",
      "HEAD",
      "--json",
    ]);
    expect(conflict.exitCode, `${conflict.stderr}${conflict.stdout}`).toBe(2);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("test area accepts repeatable --bun-test-option values", () => {
  const ran = runFrontDoor([
    "test",
    "area",
    "no-such-area",
    "--bun-test-option=--only-failures",
    "--bun-test-option=--rerun-each=1",
    "--root",
    ROOT,
    "--json",
  ]);
  expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
  expect(Reflect.get(Object(JSON.parse(ran.stdout)), "result")).toMatchObject({
    causeCode: "DOMAIN_TEST_AREA_UNKNOWN",
    outcome: "refused",
  });
});

test("test area empty and shared refusals name the bun run test:area rerun command", () => {
  const scratch = testFolder("front-door-test-area-repair-");
  try {
    mkdirSync(join(scratch, "tests", "empty-area"), { recursive: true });
    writeFileSync(
      join(scratch, "repository.json"),
      JSON.stringify({
        web: "https://github.com/owner/fixture",
        checkCommitsSince: "0123456789abcdef0123456789abcdef01234567",
        testAreas: [
          { name: "empty", folder: "tests/empty-area", holds: "folder" },
        ],
      }),
    );
    const emptyRun = runFrontDoor([
      "test",
      "area",
      "empty",
      "--root",
      scratch,
      "--json",
    ]);
    expect(emptyRun.exitCode, `${emptyRun.stderr}${emptyRun.stdout}`).toBe(3);
    const emptyBody: unknown = JSON.parse(emptyRun.stdout);
    expect(Reflect.get(Object(emptyBody), "result")).toMatchObject({
      causeCode: "DOMAIN_TEST_AREA_EMPTY",
    });
    expect(String(Reflect.get(Object(emptyBody), "message"))).toContain(
      "bun run test:area",
    );

    mkdirSync(join(scratch, "tests", "first"), { recursive: true });
    mkdirSync(join(scratch, "tests", "second"), { recursive: true });
    writeFileSync(join(scratch, "tests", "first", "a.test.ts"), "");
    writeFileSync(join(scratch, "tests", "second", "b.test.ts"), "");
    writeFileSync(
      join(scratch, "repository.json"),
      JSON.stringify({
        web: "https://github.com/owner/fixture",
        checkCommitsSince: "0123456789abcdef0123456789abcdef01234567",
        testAreas: [
          { name: "same", folder: "tests/first", holds: "folder" },
          { name: "same", folder: "tests/second", holds: "folder" },
        ],
      }),
    );
    const sharedRun = runFrontDoor([
      "test",
      "area",
      "same",
      "--root",
      scratch,
      "--json",
    ]);
    expect(sharedRun.exitCode, `${sharedRun.stderr}${sharedRun.stdout}`).toBe(
      3,
    );
    const sharedBody: unknown = JSON.parse(sharedRun.stdout);
    expect(Reflect.get(Object(sharedBody), "result")).toMatchObject({
      causeCode: "DOMAIN_TEST_AREA_SHARED",
    });
    expect(String(Reflect.get(Object(sharedBody), "message"))).toContain(
      "bun run test:area",
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("bootstrap preserves a corrupt state store reason, detail and matching Repair", () => {
  const scratch = testFolder("front-door-bootstrap-corrupt-state-");
  try {
    const stateHome = join(scratch, "state");
    writeCorruptStateStore(stateHome);
    const destination = join(scratch, "dest");
    const packet = join(scratch, "packet");
    mkdirSync(packet, { recursive: true });
    const refused = runFrontDoor(
      [
        "bootstrap",
        "--destination",
        destination,
        "--source-packet",
        packet,
        "--json",
      ],
      { TEMPLATE_STATE_HOME: stateHome },
    );
    expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(3);
    const body: unknown = JSON.parse(refused.stdout);
    expect(Reflect.get(Object(body), "result")).toMatchObject({
      causeCode: "DOMAIN_BOOTSTRAP_UNAVAILABLE",
      outcome: "refused",
      transactionState: "unchanged",
    });
    const message = String(Reflect.get(Object(body), "message"));
    expect(message).toContain("store-corrupt");
    expect(message).toContain("Repair:");
    expect(message).toContain("corrupt");
    expect(message).not.toContain("writable folder");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("fault-replay preserves earlier fault reports and Repair lines when a later fault throws", () => {
  const scratch = testFolder("front-door-fault-replay-aborted-");
  try {
    const repo = join(scratch, "repo");
    initRepository(repo);
    commit(repo, "base", {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      "src/limit.ts": "export const value = 1;\n",
      "tests/limit.test.ts":
        'import { expect, test } from "bun:test";\ntest("weak", () => expect(1).toBe(1));\n',
      "tests/planted-faults/patches/survived.patch": [
        "diff --git a/src/limit.ts b/src/limit.ts",
        "--- a/src/limit.ts",
        "+++ b/src/limit.ts",
        "@@ -1 +1 @@",
        "-export const value = 1;",
        "+export const value = 2;",
        "",
      ].join("\n"),
      "tests/planted-faults/fault-records/survived-first.json": JSON.stringify({
        id: "survived-first",
        patch: "tests/planted-faults/patches/survived.patch",
        testFile: "tests/limit.test.ts",
        title: "weak",
        source: "fixture",
      }),
      "tests/planted-faults/fault-records/missing-second.json": JSON.stringify({
        id: "missing-second",
        patch: "tests/planted-faults/patches/does-not-exist.patch",
        testFile: "tests/limit.test.ts",
        title: "weak",
        source: "fixture",
      }),
    });
    const ran = runFrontDoor([
      "fault-replay",
      "run",
      "survived-first",
      "missing-second",
      "--root",
      repo,
      "--json",
    ]);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    const body: unknown = JSON.parse(ran.stdout);
    expect(Reflect.get(Object(body), "result")).toMatchObject({
      causeCode: "DOMAIN_FAULT_REPLAY_INVALID",
    });
    const message = String(Reflect.get(Object(body), "message"));
    expect(message).toContain("SURVIVED survived-first");
    expect(message).toContain("Repair: change tests/limit.test.ts");
    expect(message).toContain("does-not-exist.patch");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("test area refuses missing and malformed repository.json with its cause and Repair", () => {
  const scratch = testFolder("front-door-test-area-unreadable-");
  try {
    const missing = runFrontDoor([
      "test",
      "area",
      "template",
      "--root",
      scratch,
      "--json",
    ]);
    expect(missing.exitCode, `${missing.stderr}${missing.stdout}`).toBe(3);
    const missingBody: unknown = JSON.parse(missing.stdout);
    const missingResult: unknown = Reflect.get(Object(missingBody), "result");
    expect(missingResult).toMatchObject({
      causeCode: "DOMAIN_TEST_AREA_UNREADABLE",
      outcome: "refused",
    });
    expect(
      String(Reflect.get(Object(missingResult), "repairAction")),
    ).toContain("Repair:");
    const missingMessage = String(Reflect.get(Object(missingBody), "message"));
    expect(missingMessage).toContain("repository.json is missing");
    expect(missingMessage).toContain(
      "Repair: start from the template's repository.json",
    );

    const malformedCases = [
      {
        content: "{}",
        expected: 'needs key "web"',
        repair: "Repair: add that key.",
      },
      {
        content: JSON.stringify({
          web: "not-a-github-url",
          checkCommitsSince: "0123456789abcdef0123456789abcdef01234567",
          testAreas: [],
        }),
        expected: "does not match",
        repair: "Repair: write a value that pattern matches.",
      },
      { content: "[]", expected: "must be an object", repair: "Repair:" },
      { content: "{", expected: "JSON", repair: "Repair:" },
    ] as const;

    for (const entry of malformedCases) {
      writeFileSync(join(scratch, "repository.json"), entry.content);
      const ran = runFrontDoor([
        "test",
        "area",
        "template",
        "--root",
        scratch,
        "--json",
      ]);
      expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
      const body: unknown = JSON.parse(ran.stdout);
      const result: unknown = Reflect.get(Object(body), "result");
      expect(result).toMatchObject({
        causeCode: "DOMAIN_TEST_AREA_UNREADABLE",
        outcome: "refused",
      });
      const message = String(Reflect.get(Object(body), "message"));
      expect(message).toContain(entry.expected);
      expect(message).toContain(entry.repair);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("pin report preserves a CliError Repair line when a kernel changeset is malformed", () => {
  const scratch = testFolder("front-door-pin-report-changeset-");
  try {
    const repo = join(scratch, "kernel");
    initRepository(repo);
    const from = commit(repo, "base", { "README.md": "base\n" });
    const to = commit(repo, "bad changeset", {
      ".changeset/broken.md": "not valid frontmatter\n",
    });
    const ran = runFrontDoor([
      "pin",
      "report",
      from,
      to,
      "--kernel",
      repo,
      "--json",
    ]);
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    const body: unknown = JSON.parse(ran.stdout);
    expect(Reflect.get(Object(body), "result")).toMatchObject({
      causeCode: "DOMAIN_PIN_REPORT_FAILED",
      outcome: "refused",
    });
    const message = String(Reflect.get(Object(body), "message"));
    expect(message).toContain(".changeset/broken.md");
    expect(message).toContain(
      "Repair: fix .changeset/broken.md so it has valid Changesets frontmatter, then rerun",
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("kernel-trial reports a bootstrap CliError as DOMAIN_PIN_TRIAL_FAILED with its Repair", () => {
  const scratch = testFolder("front-door-kernel-trial-refusal-");
  try {
    const repo = join(scratch, "kernel");
    const target = kernelRepository(
      repo,
      kernelEntries({
        sourceRoot: "kernel",
        core: "src/core",
        settings: "config/kernel",
        extras: "src/addons",
      }),
    );
    const brokenConfig = join(scratch, "broken.gitconfig");
    writeFileSync(brokenConfig, "[core\n");
    const ran = runFrontDoor(
      ["kernel-trial", target, "--kernel", repo, "--json"],
      { GIT_CONFIG_GLOBAL: brokenConfig },
    );
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(3);
    const body: unknown = JSON.parse(ran.stdout);
    expect(Reflect.get(Object(body), "result")).toMatchObject({
      causeCode: "DOMAIN_PIN_TRIAL_FAILED",
      outcome: "refused",
    });
    const message = String(Reflect.get(Object(body), "message"));
    expect(message).toContain("cannot read the template's commit with git");
    expect(message).toContain("Repair: rerun from a git clone of the template");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
