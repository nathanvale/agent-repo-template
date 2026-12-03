import { expect, test } from "bun:test";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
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
