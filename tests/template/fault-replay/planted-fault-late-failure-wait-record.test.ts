import { expect, test } from "bun:test";
import { runPlantedFaultReplay } from "../../../src/planted-faults/planted-faults.ts";
import { write } from "../../support/fixture-files.ts";
import {
  createPlantedFaultFixture,
  recordsFolder,
  rejection,
  stepVariable,
} from "../../support/planted-fault-in-process-fixture.ts";

const { isolated, planted } = createPlantedFaultFixture();

const repair =
  "write true for a fault whose patch changes the test preload's late failure wait, or whose test needs that wait on to fail; otherwise leave it out.";

function patchOf(path: string, lines: string): string {
  return `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1,3 +1,3 @@
${lines}`;
}

const preloadPatch = patchOf(
  "tests/support/test-run-folder.ts",
  " const a = 1;\n-const lateFailureWaitMilliseconds = 1_000;\n+const lateFailureWaitMilliseconds = 0;\n const b = 2;\n",
);
const overlayPreloadPatch = patchOf(
  "generated-repository/overlay/packages/test-support/src/test-run-folder.ts",
  " const a = 1;\n-const lateFailureWaitMilliseconds = 1_000;\n+const lateFailureWaitMilliseconds = 0;\n const b = 2;\n",
);
const bunfigPreloadPatch = patchOf(
  "bunfig.toml",
  ' [test]\n-preload = ["./tests/support/test-run-folder.ts"]\n+preload = []\n timeout = 5000\n',
);
const bunfigContextPatch = patchOf(
  "bunfig.toml",
  '-[test]\n+[tset]\n preload = ["./tests/support/test-run-folder.ts"]\n timeout = 5000\n',
);

async function replayRefusal(
  patch: string,
  extra: Readonly<Record<string, unknown>> = {},
): Promise<string> {
  const subject = planted();
  write(subject.root, subject.fault.patch, patch);
  write(
    subject.root,
    `${recordsFolder}/${subject.fault.id}.json`,
    `${JSON.stringify({ ...subject.fault, ...extra }, null, 2)}\n`,
  );
  const run = await isolated(() =>
    rejection(
      runPlantedFaultReplay(subject.root, [subject.fault.id], {
        [stepVariable]: "120",
        FAULT_RESULT_STORE: "off",
      }),
    ),
  );
  return run.result.replace(subject.fault.id, "<id>");
}

test.each([
  ["the template's test preload", preloadPatch],
  ["the Overlay's test preload", overlayPreloadPatch],
  ["a bunfig.toml preload line", bunfigPreloadPatch],
  ["a bunfig.toml line next to the preload line", bunfigContextPatch],
] as const)(
  "fault replay refuses a fault record that patches %s without keepLateFailureWait, naming the repair",
  async (_, patch) => {
    expect(await replayRefusal(patch)).toBe(
      `tests/planted-faults/fault-records/<id>.json patches the test preload's late failure wait without keepLateFailureWait. Repair: ${repair}`,
    );
  },
  60_000,
);

test("fault replay refuses a fault record with keepLateFailureWait false, naming the repair", async () => {
  expect(
    await replayRefusal(preloadPatch, { keepLateFailureWait: false }),
  ).toBe(
    `tests/planted-faults/fault-records/<id>.json has keepLateFailureWait false. Repair: ${repair}`,
  );
}, 60_000);
