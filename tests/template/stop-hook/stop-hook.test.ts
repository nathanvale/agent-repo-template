import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import {
  leaveUnresolvedCase,
  whileScopeHeld,
} from "../../support/pending-fixture.ts";
import {
  cliJson,
  containing,
  plantTest,
  runWith,
  stateEnv,
  stopHookFixture,
  stopPayload,
} from "../../support/stop-hook-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { toolEnv } from "../../support/tool-env.ts";

setDefaultTimeout(300_000);

const glue = join(ROOT, "scripts", "stop-hook.sh");

type Hook = { readonly root: string; readonly stateHome: string };

function withHook(run: (hook: Hook) => void | Promise<void>) {
  return async () => {
    const root = realpathSync(stopHookFixture("stop-hook-"));
    const stateHome = join(testFolder("stop-hook-state-"), "state");
    try {
      await run({ root, stateHome });
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(join(stateHome, ".."), { recursive: true, force: true });
    }
  };
}

function stop(hook: Hook) {
  return runWith(
    [glue, "--root", hook.root],
    toolEnv({
      CLAUDE_PROJECT_DIR: ROOT,
      TEMPLATE_STATE_HOME: hook.stateHome,
    }),
    stopPayload,
  );
}

function stopJson(hook: Hook, ...args: string[]) {
  return cliJson(args, stateEnv(hook.stateHome));
}

function attemptsFileOf(hook: Hook): string {
  const digest = createHash("sha256").update(hook.root).digest("hex");
  return join(hook.stateHome, "stop-hook", `${digest}.json`);
}

function unfinishedOf(envelope: unknown): unknown {
  return Reflect.get(
    Object(
      Reflect.get(Object(Reflect.get(Object(envelope), "result")), "data"),
    ),
    "unfinished",
  );
}

test(
  "through the glue, with the Stop payload on stdin, a planted failing test blocks three stops with exit 2, the fourth steps aside with exit 0, and after the fix the hook passes with the count at 0",
  withHook((hook) => {
    plantTest(hook.root, "echo planted failure 1>&2 && exit 1");
    const stops = [1, 2, 3, 4].map(() => stop(hook));
    expect(stops.map((ran) => ran.exitCode)).toEqual([2, 2, 2, 0]);
    expect(
      stops
        .slice(0, 3)
        .map(
          (ran) => /Stop blocked \(attempt (\d) of 3\)/.exec(ran.stderr)?.[1],
        ),
    ).toEqual(["1", "2", "3"]);
    for (const ran of stops.slice(0, 3)) {
      expect(ran.stderr).toContain("failed: //#test (log: ");
      expect(ran.stderr).toContain("planted failure");
      expect(ran.stderr).toContain("Repair: fix each failed task");
      expect(ran.stdout).toBe("");
    }
    expect(stops[3]?.stdout).toContain(
      "Stop hook stepped aside after 3 blocked stops in a row; still failing: //#test",
    );
    plantTest(hook.root, "echo passing again");
    expect(stopJson(hook, "stop-hook", "--root", hook.root)).toMatchObject({
      exitCode: 0,
      envelope: {
        result: {
          commandIdentity: "bun-typescript-template.stop-hook",
          causeCode: "SUCCESS_COMPLETED",
          data: { blockedAttempts: 0 },
          effects: { completed: ["stop-hook.attempts"] },
        },
      },
    });
    expect(stopJson(hook, "pending")).toMatchObject({
      exitCode: 0,
      envelope: { result: { data: { unfinished: [] } } },
    });
  }),
);

test(
  "with nothing affected the hook passes within 5 seconds and keeps the count at 0",
  withHook((hook) => {
    const started = performance.now();
    const ran = stop(hook);
    const seconds = (performance.now() - started) / 1_000;
    expect({ exitCode: ran.exitCode, fast: seconds < 5 }).toEqual({
      exitCode: 0,
      fast: true,
    });
    expect(ran.stdout).toContain("Stop hook passed");
  }),
);

test(
  "a pass after two blocked stops resets the count, so the next failure blocks as attempt 1 again",
  withHook((hook) => {
    plantTest(hook.root, "exit 1");
    expect([stop(hook), stop(hook)].map((ran) => ran.exitCode)).toEqual([2, 2]);
    plantTest(hook.root, "echo passing");
    expect(stop(hook).exitCode).toBe(0);
    plantTest(hook.root, "exit 1");
    expect(stop(hook).stderr).toContain("Stop blocked (attempt 1 of 3)");
  }),
);

test(
  "a count that does not read back fails unconfirmed and is listed by pending, and the next Stop hook for that checkout supersedes the case and runs",
  withHook((hook) => {
    const file = attemptsFileOf(hook);
    mkdirSync(join(file, ".."), { recursive: true });
    symlinkSync("/dev/null", file);
    expect(stopJson(hook, "stop-hook", "--root", hook.root)).toMatchObject({
      exitCode: 3,
      envelope: {
        result: {
          causeCode: "DOMAIN_STOP_HOOK_UNCONFIRMED",
          transactionState: "unknown",
          repairAction: containing("bun run pending"),
        },
      },
    });
    const listed = stopJson(hook, "pending");
    expect(listed).toMatchObject({
      exitCode: 0,
      envelope: {
        result: {
          data: {
            unfinished: [
              {
                commandIdentity: "bun-typescript-template.stop-hook",
                effects: ["stop-hook.attempts"],
                scope: [`checkout ${hook.root}`],
              },
            ],
          },
        },
      },
    });
    const operationId: unknown = Reflect.get(
      Object(Reflect.get(Object(unfinishedOf(listed.envelope)), 0)),
      "operationId",
    );
    rmSync(file);
    expect(stopJson(hook, "stop-hook", "--root", hook.root)).toMatchObject({
      exitCode: 0,
      envelope: {
        result: {
          causeCode: "SUCCESS_COMPLETED",
          superseded: [operationId],
          data: { blockedAttempts: 0 },
        },
      },
    });
    expect(unfinishedOf(stopJson(hook, "pending").envelope)).toEqual([]);
  }),
);

test(
  "an unfinished change to the same checkout from another command is not superseded, and the Stop hook refuses it as unresolved and names pending",
  withHook(async (hook) => {
    await leaveUnresolvedCase(hook.stateHome, "checkout", hook.root);
    expect(stopJson(hook, "stop-hook", "--root", hook.root)).toMatchObject({
      exitCode: 3,
      envelope: {
        result: {
          causeCode: "DOMAIN_STOP_HOOK_UNRESOLVED",
          repairAction: containing("bun run pending"),
          handoff: { owner: "human" },
        },
      },
    });
  }),
);

test(
  "a Stop hook for a checkout whose count another run is writing is refused as held and names pending",
  withHook(async (hook) => {
    const held = await whileScopeHeld(
      hook.stateHome,
      "checkout",
      hook.root,
      () => stopJson(hook, "stop-hook", "--root", hook.root),
    );
    expect(held).toMatchObject({
      exitCode: 3,
      envelope: {
        result: {
          causeCode: "DOMAIN_STOP_HOOK_HELD",
          repairAction: containing("bun run pending"),
          handoff: { owner: "human" },
        },
      },
    });
  }),
);

test(
  "a state folder that is a file cannot take the count, and the Stop hook refuses as unavailable",
  withHook((hook) => {
    mkdirSync(join(hook.stateHome, ".."), { recursive: true });
    writeFileSync(hook.stateHome, "not a folder\n");
    expect(stopJson(hook, "stop-hook", "--root", hook.root)).toMatchObject({
      exitCode: 3,
      envelope: {
        result: {
          causeCode: "DOMAIN_STOP_HOOK_UNAVAILABLE",
          repairAction: containing("TEMPLATE_STATE_HOME"),
        },
      },
    });
  }),
);

test("with no state home set, the Stop hook refuses with its Repair before it touches any folder", () => {
  const env = toolEnv();
  for (const name of ["TEMPLATE_STATE_HOME", "XDG_STATE_HOME", "HOME"])
    Reflect.deleteProperty(env, name);
  const ran = cliJson(["stop-hook", "--root", ROOT], env);
  expect(ran).toMatchObject({
    exitCode: 3,
    envelope: {
      result: {
        causeCode: "DOMAIN_STATE_HOME_UNSET",
        repairAction: containing("set TEMPLATE_STATE_HOME"),
      },
    },
  });
});
