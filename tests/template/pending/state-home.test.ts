import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  frontDoorStateRoot,
  pendingStep,
  resolvedPathOf,
  missingStateHomeMessage,
} from "../../../src/shared/state-home.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { stopHookCommand } from "../../../src/stop-hook/command.ts";
import { pinMoveCommand } from "../../../src/pin/command.ts";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const suffix = join("my-agent-dojo", "bun-typescript-template", "state");

test("TEMPLATE_STATE_HOME wins over XDG_STATE_HOME and HOME", () => {
  expect(
    frontDoorStateRoot({
      TEMPLATE_STATE_HOME: "/fixture/home",
      XDG_STATE_HOME: "/x/state",
      HOME: "/x/home",
    }),
  ).toBe("/fixture/home");
});

test("without it the state home is the XDG state folder, then HOME's .local/state", () => {
  expect(frontDoorStateRoot({ XDG_STATE_HOME: "/x/state", HOME: "/h" })).toBe(
    join("/x/state", suffix),
  );
  expect(frontDoorStateRoot({ HOME: "/h" })).toBe(
    join("/h", ".local", "state", suffix),
  );
  expect(frontDoorStateRoot({ TEMPLATE_STATE_HOME: "", HOME: "/h" })).toBe(
    join("/h", ".local", "state", suffix),
  );
});

test("with none set, or a relative TEMPLATE_STATE_HOME, there is no state home, and the message names its Repair", () => {
  expect(frontDoorStateRoot({})).toBeUndefined();
  expect(frontDoorStateRoot({ HOME: "relative" })).toBeUndefined();
  expect(
    frontDoorStateRoot({ TEMPLATE_STATE_HOME: "relative", HOME: "/h" }),
  ).toBeUndefined();
  expect(missingStateHomeMessage).toContain("takes precedence");
  expect(missingStateHomeMessage).toContain("unset TEMPLATE_STATE_HOME");
  expect(missingStateHomeMessage).toContain("Repair: set TEMPLATE_STATE_HOME");
});

test("pending is the step every state refusal points at", () => {
  expect(pendingStep).toEqual({
    kind: "command",
    command: "bun-typescript-template.pending",
    args: [],
  });
});

test("resolvedPathOf resolves a folder that does not exist yet from its nearest folder that does", () => {
  const folder = testFolder("state-home-");
  expect(resolvedPathOf(join(folder, "a", "b"))).toBe(join(folder, "a", "b"));
});

test("every refusal the state commands can give names a Repair, and the three name the unset state home", () => {
  const state = stateAddon({ root: join(ROOT, "no-state"), report: "x" });
  const parse = (value: string) => value as never;
  const commands = [
    pendingCommand(state, undefined),
    stopHookCommand(state, undefined, parse),
    pinMoveCommand(ROOT, state, undefined),
  ];
  for (const { stations } of commands) {
    const refusals = stations.filter(
      ({ causeCode }) => !causeCode.startsWith("SUCCESS_"),
    );
    expect(
      refusals.filter(
        ({ repairAction }) =>
          typeof repairAction !== "string" || repairAction.trim() === "",
      ),
    ).toEqual([]);
    expect(stations.map(({ causeCode }) => causeCode)).toContain(
      "DOMAIN_STATE_HOME_UNSET",
    );
  }
});

test("every held, unresolved, unavailable or unconfirmed refusal of a changing command names pending in its Repair", () => {
  const state = stateAddon({ root: join(ROOT, "no-state"), report: "x" });
  const parse = (value: string) => value as never;
  const named = [
    ...stopHookCommand(state, undefined, parse).stations,
    ...pinMoveCommand(ROOT, state, undefined).stations,
  ].filter(({ causeCode }) =>
    /_(HELD|UNRESOLVED|UNAVAILABLE|UNCONFIRMED|FAILED_UNKNOWN)$/.test(
      causeCode,
    ),
  );
  expect(named.length).toBeGreaterThanOrEqual(8);
  expect(
    named
      .filter(({ repairAction }) => !String(repairAction).includes("pending"))
      .map(({ causeCode }) => causeCode),
  ).toEqual([]);
});
