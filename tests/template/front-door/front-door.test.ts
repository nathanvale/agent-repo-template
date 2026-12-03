import { expect, test } from "bun:test";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { toolEnv } from "../../support/tool-env.ts";
import { frontDoorCommands } from "../../../src/front-door-commands.ts";

const cli = join(ROOT, "src", "cli.ts");

function run(args: readonly string[]) {
  const ran = Bun.spawnSync([process.execPath, cli, ...args], {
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
  expect(frontDoorCommands.map(({ route }) => route.join(" "))).toEqual([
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
  const refusals = frontDoorCommands.flatMap(({ stations }) =>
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
  frontDoorCommands.map(({ route, summary }) => [route, summary] as const),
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
