import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import {
  leaveUnresolvedCase,
  whileScopeHeld,
} from "../../support/pending-fixture.ts";
import {
  cliJson,
  containing,
  runWith,
  stateEnv,
} from "../../support/stop-hook-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { toolEnv } from "../../support/tool-env.ts";

const cli = join(ROOT, "src", "cli.ts");

function withFolder(run: (folder: string) => void | Promise<void>) {
  return async () => {
    const folder = testFolder("pending-");
    try {
      await run(folder);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };
}

test(
  "pending reports no unfinished change before the state folder exists, and does not create it",
  withFolder((folder) => {
    const stateHome = join(folder, "state");
    const ran = runWith(
      [process.execPath, cli, "pending"],
      stateEnv(stateHome),
    );
    expect(ran).toEqual({
      exitCode: 0,
      stdout: `0 unfinished changes in ${stateHome}.\n{\n  "unfinished": []\n}\n`,
      stderr: "",
    });
    expect(existsSync(stateHome)).toBe(false);
  }),
);

test(
  "without TEMPLATE_STATE_HOME the state folder sits under XDG_STATE_HOME",
  withFolder((folder) => {
    const env = toolEnv({ XDG_STATE_HOME: folder });
    Reflect.deleteProperty(env, "TEMPLATE_STATE_HOME");
    const ran = runWith([process.execPath, cli, "pending"], env);
    expect(ran.stdout).toStartWith(
      `0 unfinished changes in ${join(folder, "my-agent-dojo", "bun-typescript-template", "state")}.\n`,
    );
  }),
);

test(
  "pending lists a change another command left unfinished, with its scope",
  withFolder(async (folder) => {
    const stateHome = join(folder, "state");
    await leaveUnresolvedCase(stateHome, "checkout", folder);
    expect(cliJson(["pending"], stateEnv(stateHome))).toMatchObject({
      exitCode: 0,
      envelope: {
        result: {
          data: {
            unfinished: [
              {
                commandIdentity: "bun-typescript-template.hold",
                scope: [`checkout ${folder}`],
              },
            ],
          },
        },
      },
    });
  }),
);

test(
  "pending refuses a corrupt state folder with a repair",
  withFolder((folder) => {
    const stateHome = join(folder, "state");
    mkdirSync(stateHome);
    writeFileSync(join(stateHome, "format"), "not a journal\n");
    expect(
      runWith([process.execPath, cli, "pending"], stateEnv(stateHome)),
    ).toEqual({
      exitCode: 3,
      stdout: "",
      stderr: `bun-typescript-template: The state folder ${stateHome} is corrupt. Repair: check its permissions and contents, then run pending again. [DOMAIN_PRECONDITION_UNMET]\n`,
    });
  }),
);

test("with no state home set, pending refuses with its Repair", () => {
  const env = toolEnv();
  for (const name of ["TEMPLATE_STATE_HOME", "XDG_STATE_HOME", "HOME"])
    Reflect.deleteProperty(env, name);
  expect(cliJson(["pending"], env)).toMatchObject({
    exitCode: 3,
    envelope: {
      result: {
        causeCode: "DOMAIN_STATE_HOME_UNSET",
        repairAction: containing("set TEMPLATE_STATE_HOME"),
      },
    },
  });
});

test("a relative TEMPLATE_STATE_HOME is not a state home", () => {
  const env = toolEnv({ TEMPLATE_STATE_HOME: "relative/state" });
  Reflect.deleteProperty(env, "XDG_STATE_HOME");
  Reflect.deleteProperty(env, "HOME");
  expect(cliJson(["pending"], env)).toMatchObject({
    exitCode: 3,
    envelope: { result: { causeCode: "DOMAIN_STATE_HOME_UNSET" } },
  });
});

test("with no state home set, pin move refuses with the same Repair before it changes anything", () => {
  const env = toolEnv();
  for (const name of ["TEMPLATE_STATE_HOME", "XDG_STATE_HOME", "HOME"])
    Reflect.deleteProperty(env, name);
  expect(cliJson(["pin", "move", "0".repeat(40)], env)).toMatchObject({
    exitCode: 3,
    envelope: {
      result: {
        commandIdentity: "bun-typescript-template.pin.move",
        causeCode: "DOMAIN_STATE_HOME_UNSET",
        transactionState: "unchanged",
        repairAction: containing("set TEMPLATE_STATE_HOME"),
      },
    },
  });
});

test(
  "whileScopeHeld awaits an async callback before releasing the scope lock",
  withFolder(async (folder) => {
    const stateHome = join(folder, "state");
    const heldDuringAsync = await whileScopeHeld(
      stateHome,
      "checkout",
      folder,
      async () => {
        await Promise.resolve();
        await Promise.resolve();
        return cliJson(["stop-hook", "--root", folder], stateEnv(stateHome));
      },
    );
    expect(heldDuringAsync).toMatchObject({
      exitCode: 3,
      envelope: {
        result: {
          causeCode: "DOMAIN_STOP_HOOK_HELD",
        },
      },
    });
  }),
);
