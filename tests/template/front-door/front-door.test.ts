import { expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { frontDoorCommands } from "../../../src/front-door-commands.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { toolEnv } from "../../support/tool-env.ts";
import { runFrontDoor } from "./front-door-fixture.ts";

const declaredCommands = frontDoorCommands(
  stateAddon({
    root: join(ROOT, ".front-door-inspect"),
    report: pendingIdentity,
  }),
  undefined,
);

test("the front door holds the template's own commands", () => {
  expect(declaredCommands.map(({ route }) => route.join(" "))).toEqual([
    "bootstrap",
    "changesets gate",
    "cli-inventory check",
    "commits check",
    "commits message",
    "commits labels",
    "fault-replay run",
    "tests flaky",
    "kernel-trial",
    "move unchanged",
    "paths naming",
    "pin report",
    "planted-fault add",
    "release-age-wait gate",
    "repo-settings",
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
  const help = runFrontDoor([...route, "--help"]);
  expect(
    {
      exitCode: help.exitCode,
      summary: help.stdout.includes(summary),
    },
    `${help.stderr}${help.stdout}`,
  ).toEqual({
    exitCode: 0,
    summary: true,
  });
});

test("an unknown option is a usage error that exits 2 and names the option", () => {
  const ran = runFrontDoor(["tasks", "run", "test", "--no-such-option"]);
  expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(2);
  expect(ran.stderr).toContain("--no-such-option");
});

test("a refusal prints one JSON envelope with its cause, repair and next step", () => {
  const ran = runFrontDoor(["commits", "check", "--json"]);
  expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(2);
  const refused = runFrontDoor([
    "changesets",
    "gate",
    "--root",
    ROOT,
    "--base",
    "no-such-revision",
    "--json",
  ]);
  expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(3);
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
      const launched = verify(["launch", runFolder, "src/cli.ts"]);
      expect(launched.exitCode, JSON.stringify(launched)).toBe(0);
      const stateHome = join(runFolder, "scratch", "state");
      expect(scenarios).toEqual([
        "bootstrap.json",
        "changesets-gate.json",
        "cli-inventory-check.json",
        "commits-check.json",
        "commits-message.json",
        "fault-replay-run.json",
        "flaky-tests.json",
        "kernel-trial.json",
        "pending.json",
        "pin-report.json",
        "planted-fault-add.json",
        "repo-settings.json",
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

const stateCommands = [
  ["pending"],
  ["stop-hook"],
  ["tests", "flaky", "record"],
] as const;

test.each(stateCommands.map((route) => [route] as const))(
  "%s prints help that names its route",
  (route) => {
    const help = runFrontDoor([...route, "--help"]);
    expect(help.exitCode, `${help.stderr}${help.stdout}`).toBe(0);
    expect(help.stdout).toContain(route.join(" "));
  },
);

test("pre-push hook calls bun run fault-replay instead of deleted scripts/planted-faults.ts", () => {
  const hook = readFileSync(join(ROOT, ".githooks", "pre-push"), "utf8");
  expect(hook).toContain('bun run fault-replay --changed-since "$replay_base"');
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
  const refusedBootstrap = runFrontDoor(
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
  expect(
    refusedBootstrap.exitCode,
    `${refusedBootstrap.stderr}${refusedBootstrap.stdout}`,
  ).toBe(3);
  expect(
    Reflect.get(Object(JSON.parse(refusedBootstrap.stdout)), "result"),
  ).toMatchObject({
    causeCode: "DOMAIN_STATE_HOME_UNSET",
    outcome: "refused",
    transactionState: "unchanged",
  });
  const refusedAdd = runFrontDoor(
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
  expect(refusedAdd.exitCode, `${refusedAdd.stderr}${refusedAdd.stdout}`).toBe(
    3,
  );
  expect(
    Reflect.get(Object(JSON.parse(refusedAdd.stdout)), "result"),
  ).toMatchObject({
    causeCode: "DOMAIN_STATE_HOME_UNSET",
    outcome: "refused",
    transactionState: "unchanged",
  });
});
