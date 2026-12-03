import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { cliCauses } from "../../../src/causes.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { plantedFaultAddCommand } from "../../../src/planted-faults/add-command.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { commit, initRepository } from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { toolEnv } from "../../support/tool-env.ts";
import { frontDoorCommands } from "../../../src/front-door-commands.ts";
import { pendingIdentity } from "../../../src/state-home.ts";

const cli = join(ROOT, "src", "cli.ts");
const declaredCommands = frontDoorCommands(
  stateAddon({
    root: join(ROOT, ".front-door-inspect"),
    report: pendingIdentity,
  }),
  undefined,
);

function run(
  args: readonly string[],
  extraEnv?: Readonly<Record<string, string>>,
) {
  const ran = Bun.spawnSync([process.execPath, cli, ...args], {
    ...(extraEnv === undefined ? {} : { env: toolEnv(extraEnv) }),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
  };
}

test("the front door holds the template's own commands", () => {
  expect(declaredCommands.map(({ route }) => route.join(" "))).toEqual([
    "bootstrap",
    "changesets gate",
    "cli-inventory check",
    "commits check",
    "fault-replay run",
    "kernel-trial",
    "pin report",
    "planted-fault add",
    "setup",
    "tasks run",
    "test area",
  ]);
});

test("every refusal a front-door command can give names a Repair", () => {
  const refusals = declaredCommands.flatMap(({ stations }) =>
    stations.filter(({ causeCode }) => !causeCode.startsWith("SUCCESS_")),
  );
  expect(refusals.length).toBeGreaterThanOrEqual(10);
  expect(
    refusals
      .filter(
        ({ repairAction }) =>
          typeof repairAction !== "string" || repairAction.trim() === "",
      )
      .map(
        ({ commandIdentity, causeCode }) => `${commandIdentity} ${causeCode}`,
      ),
  ).toEqual([]);
});

test.each(
  declaredCommands.map(({ route, summary }) => [route, summary] as const),
)("%s prints help that holds its summary", (route, summary) => {
  const help = run([...route, "--help"]);
  expect({
    exitCode: help.exitCode,
    summary: help.stdout.includes(summary),
  }).toEqual({
    exitCode: 0,
    summary: true,
  });
});

test("an unknown option is a usage error that exits 2 and names the option", () => {
  const ran = run(["tasks", "run", "test", "--no-such-option"]);
  expect(ran.exitCode).toBe(2);
  expect(ran.stderr).toContain("--no-such-option");
});

test("a refusal prints one JSON envelope with its cause, repair and next step", () => {
  const ran = run(["commits", "check", "--json"]);
  expect(ran.exitCode).toBe(2);
  const refused = run([
    "changesets",
    "gate",
    "--root",
    ROOT,
    "--base",
    "no-such-revision",
    "--json",
  ]);
  expect(refused.exitCode).toBe(3);
  const result: unknown = Reflect.get(
    Object(JSON.parse(refused.stdout)),
    "result",
  );
  const repairAction = String(Reflect.get(Object(result), "repairAction"));
  expect(repairAction).toContain("Run git fetch for the base ref");
  expect(
    String(Reflect.get(Object(JSON.parse(refused.stdout)), "message")),
  ).toContain(
    "Repair: run git fetch for no-such-revision (unshallow a shallow clone)",
  );
  expect(result).toMatchObject({
    causeCode: "DOMAIN_CHANGESETS_GIT_FAILED",
    next: { kind: "instruction" },
  });
});

const verifier = join(
  ROOT,
  "node_modules",
  "agent-cli-kernel",
  "skills",
  "verify-cli",
  "verify.ts",
);

function verify(args: readonly string[], stateHome?: string) {
  const ran = Bun.spawnSync([process.execPath, verifier, ...args], {
    cwd: ROOT,
    env: toolEnv(
      stateHome === undefined ? {} : { TEMPLATE_STATE_HOME: stateHome },
    ),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 240_000,
  });
  return {
    exitCode: ran.exitCode,
    output: `${ran.stdout.toString()}${ran.stderr.toString()}`,
  };
}

const scenarios = readdirSync(join(ROOT, "verify")).sort();
const verifyTimeout = (scenarios.length + 1) * 10_000;

test(
  "verify-cli drives a scenario for each front-door command and every step is met",
  () => {
    const folder = testFolder("front-door-verify-");
    try {
      const runFolder = join(folder, "run");
      expect(verify(["launch", runFolder, "src/cli.ts"]).exitCode).toBe(0);
      const stateHome = join(runFolder, "scratch", "state");
      expect(scenarios).toEqual([
        "bootstrap.json",
        "changesets-gate.json",
        "cli-inventory-check.json",
        "commits-check.json",
        "fault-replay-run.json",
        "kernel-trial.json",
        "pending.json",
        "pin-report.json",
        "planted-fault-add.json",
        "setup.json",
        "stop-hook.json",
        "tasks-run.json",
        "test-area.json",
      ]);
      for (const scenario of scenarios) {
        const driven = verify(
          ["drive", runFolder, join("verify", scenario)],
          stateHome,
        );
        expect([scenario, driven.exitCode]).toEqual([scenario, 0]);
        expect(driven.output).toMatch(/^\d+ steps met\./);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
  verifyTimeout,
);

const stateCommands = [["pending"], ["stop-hook"]] as const;

test.each(stateCommands)("%s prints help that names its route", (route) => {
  const help = run([route, "--help"]);
  expect(help.exitCode).toBe(0);
  expect(help.stdout).toContain(route);
});

test("pre-push hook calls bun run fault-replay instead of deleted scripts/planted-faults.ts", () => {
  const hook = readFileSync(join(ROOT, ".githooks", "pre-push"), "utf8");
  expect(hook).toContain('bun run fault-replay --changed-since "$base"');
  expect(hook).not.toContain("scripts/planted-faults.ts");
});

test("bootstrap and planted-fault add are changing commands that refuse a relative state home", () => {
  const bootstrap = declaredCommands.find(
    ({ commandIdentity }) =>
      commandIdentity === "bun-typescript-template.bootstrap",
  );
  const addFault = declaredCommands.find(
    ({ commandIdentity }) =>
      commandIdentity === "bun-typescript-template.planted-fault.add",
  );
  expect(bootstrap?.effectClass).toBe("repository-local");
  expect(addFault?.effectClass).toBe("repository-local");
  const relative = { TEMPLATE_STATE_HOME: "relative/state" };
  const refusedBootstrap = run(
    [
      "bootstrap",
      "--destination",
      join(ROOT, "unused"),
      "--source-packet",
      join(ROOT, "packet"),
      "--json",
    ],
    relative,
  );
  expect(refusedBootstrap.exitCode).toBe(3);
  expect(
    Reflect.get(Object(JSON.parse(refusedBootstrap.stdout)), "result"),
  ).toMatchObject({
    causeCode: "DOMAIN_STATE_HOME_UNSET",
    outcome: "refused",
    transactionState: "unchanged",
  });
  const refusedAdd = run(
    [
      "planted-fault",
      "add",
      "HEAD",
      "src/cli.ts",
      "tests/template/front-door/front-door.test.ts",
      "title",
      "--json",
    ],
    relative,
  );
  expect(refusedAdd.exitCode).toBe(3);
  expect(
    Reflect.get(Object(JSON.parse(refusedAdd.stdout)), "result"),
  ).toMatchObject({
    causeCode: "DOMAIN_STATE_HOME_UNSET",
    outcome: "refused",
    transactionState: "unchanged",
  });
});

test("fault-replay run accepts four or more ids via repeatable --id and refuses combining --id with --changed-since", () => {
  const scratch = testFolder("front-door-fault-replay-ids-");
  try {
    mkdirSync(join(scratch, "tests", "planted-faults"), { recursive: true });
    writeFileSync(
      join(scratch, "tests", "planted-faults", "fault-records.json"),
      JSON.stringify([
        {
          id: "known-fault",
          patch: "tests/planted-faults/patches/known.patch",
          testFile: "tests/known.test.ts",
          title: "known",
          source: "fixture",
        },
      ]),
    );
    writeFileSync(join(scratch, "tests", "known.test.ts"), "");
    const fourIds = run([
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
    expect(fourIds.exitCode).toBe(3);
    expect(
      Reflect.get(Object(JSON.parse(fourIds.stdout)), "result"),
    ).toMatchObject({
      causeCode: "DOMAIN_FAULT_REPLAY_UNKNOWN_ID",
      outcome: "refused",
    });
    expect(
      String(Reflect.get(Object(JSON.parse(fourIds.stdout)), "message")),
    ).toContain("missing-four");
    const conflict = run([
      "fault-replay",
      "run",
      "--id",
      "missing-one",
      "--changed-since",
      "HEAD",
      "--json",
    ]);
    expect(conflict.exitCode).toBe(2);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("test area accepts repeatable --bun-test-option values", () => {
  const ran = run([
    "test",
    "area",
    "no-such-area",
    "--bun-test-option=--only-failures",
    "--bun-test-option=--rerun-each=1",
    "--root",
    ROOT,
    "--json",
  ]);
  expect(ran.exitCode).toBe(3);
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
    const emptyRun = run([
      "test",
      "area",
      "empty",
      "--root",
      scratch,
      "--json",
    ]);
    expect(emptyRun.exitCode).toBe(3);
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
    const sharedRun = run([
      "test",
      "area",
      "same",
      "--root",
      scratch,
      "--json",
    ]);
    expect(sharedRun.exitCode).toBe(3);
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
    mkdirSync(join(stateHome, "coordination"), {
      recursive: true,
      mode: 0o700,
    });
    mkdirSync(join(stateHome, "staging"), { recursive: true, mode: 0o700 });
    mkdirSync(join(stateHome, "operations", "unexpected-entry"), {
      recursive: true,
      mode: 0o700,
    });
    chmodSync(stateHome, 0o700);
    chmodSync(join(stateHome, "operations"), 0o700);
    const formatBody = JSON.stringify({
      journal: "contract3.state",
      format: 1,
      kind: "format",
    });
    const formatDigest = createHash("sha256")
      .update("format\n")
      .update(formatBody)
      .digest("hex");
    writeFileSync(
      join(stateHome, "format"),
      `C3S1 format ${String(Buffer.byteLength(formatBody)).padStart(10, "0")} ${formatDigest}\n${formatBody}\n`,
    );
    const destination = join(scratch, "dest");
    const packet = join(scratch, "packet");
    mkdirSync(packet, { recursive: true });
    const refused = run(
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
    expect(refused.exitCode).toBe(3);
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

test("planted-fault add reads fault-records.json inside the transaction so concurrent adds keep both records", async () => {
  const scratch = testFolder("front-door-planted-fault-concurrent-");
  try {
    const repo = join(scratch, "repo");
    const stateHome = join(scratch, "state");
    initRepository(repo);
    commit(repo, "base", {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      "src/alpha.ts": "export const alpha = 0;\n",
      "src/beta.ts": "export const beta = 0;\n",
    });
    const fixAlpha = commit(repo, "fix: guard alpha", {
      "src/alpha.ts": "export const alpha = 1;\n",
      "tests/alpha.test.ts":
        'import { expect, test } from "bun:test";\ntest("alpha", () => expect(1).toBe(1));\n',
    });
    const fixBeta = commit(repo, "fix: guard beta", {
      "src/beta.ts": "export const beta = 1;\n",
      "tests/beta.test.ts":
        'import { expect, test } from "bun:test";\ntest("beta", () => expect(1).toBe(1));\n',
    });

    const realState = stateAddon({ root: stateHome, report: pendingIdentity });
    const buildContract = (state: ReturnType<typeof stateAddon>) =>
      contractFor({
        cli: "bun-typescript-template",
        causes: cliCauses,
        installedAddons: ["state"],
        state: state.descriptor,
        commands: [
          plantedFaultAddCommand(state, stateHome),
          pendingCommand(state, stateHome),
        ],
      });

    const runWith = (
      state: ReturnType<typeof stateAddon>,
      argv: readonly string[],
    ) =>
      runInProcess(buildContract(state), {
        emergencyRecord: state.emergencyRecord,
      })(argv);

    let interleaved = false;
    const wrappedState: ReturnType<typeof stateAddon> = {
      ...realState,
      transaction: async (capability, declaration, work) => {
        if (!interleaved) {
          interleaved = true;
          const first = await runWith(realState, [
            "planted-fault",
            "add",
            fixAlpha,
            "src/alpha.ts",
            "tests/alpha.test.ts",
            "alpha",
            "--root",
            repo,
            "--json",
          ]);
          expect(first.kind).toBe("envelope");
          if (first.kind === "envelope") expect(first.exitCode).toBe(0);
        }
        return realState.transaction(capability, declaration, work);
      },
    };

    const second = await runWith(wrappedState, [
      "planted-fault",
      "add",
      fixBeta,
      "src/beta.ts",
      "tests/beta.test.ts",
      "beta",
      "--root",
      repo,
      "--json",
    ]);
    expect(second.kind).toBe("envelope");
    if (second.kind === "envelope") expect(second.exitCode).toBe(0);

    const saved = JSON.parse(
      readFileSync(
        join(repo, "tests", "planted-faults", "fault-records.json"),
        "utf8",
      ),
    ) as { readonly id: string }[];
    expect(saved.map(({ id }) => id)).toEqual([
      `${fixAlpha}-alpha`,
      `${fixBeta}-beta`,
    ]);

    const duplicate = await runWith(realState, [
      "planted-fault",
      "add",
      fixBeta,
      "src/beta.ts",
      "tests/beta.test.ts",
      "beta",
      "--root",
      repo,
      "--json",
    ]);
    expect(duplicate.kind).toBe("envelope");
    if (duplicate.kind === "envelope") {
      expect(duplicate.exitCode).toBe(3);
      expect(duplicate.envelope.result.causeCode).toBe(
        "DOMAIN_PLANTED_FAULT_DUPLICATE",
      );
    }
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
      "tests/planted-faults/fault-records.json": JSON.stringify([
        {
          id: "survived-first",
          patch: "tests/planted-faults/patches/survived.patch",
          testFile: "tests/limit.test.ts",
          title: "weak",
          source: "fixture",
        },
        {
          id: "missing-second",
          patch: "tests/planted-faults/patches/does-not-exist.patch",
          testFile: "tests/limit.test.ts",
          title: "weak",
          source: "fixture",
        },
      ]),
    });
    const ran = run([
      "fault-replay",
      "run",
      "survived-first",
      "missing-second",
      "--root",
      repo,
      "--json",
    ]);
    expect(ran.exitCode).toBe(3);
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
