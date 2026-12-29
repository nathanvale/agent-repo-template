import { afterAll, describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BunRun } from "../../../src/dependency-advisory/dependency-advisory.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { runFrontDoor } from "../../../src/cli.ts";
import {
  type CheckResult,
  doctor,
  formatDoctorReport,
} from "../../../src/doctor/doctor.ts";
import { bunSupportFloor } from "../../support/bun-pin.ts";
import { doctorFixture, fallowDoctor } from "../../support/doctor-fixture.ts";
import { readRealToolchainPin } from "../../support/mise-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const { withToolchain, cleanup } = doctorFixture();
const repoPin = readRealToolchainPin();
const folders: string[] = [];

afterAll(() => {
  cleanup();
  for (const folder of folders) rmSync(folder, { recursive: true });
});

const install = "bun install --frozen-lockfile";
const cleanAudit: BunRun = () =>
  Promise.resolve({ stdout: "{}", stderr: "", exitCode: 0 });

function stub(body: string, exitCode = 0): string {
  return `#!/bin/sh\ncat <<'REPORT'\n${body}\nREPORT\nexit ${exitCode}\n`;
}

function root(fallow: string | null): string {
  return withToolchain("6.0.2", {}, fallow);
}

function reported(report: object, exitCode = 0): string {
  return root(fallowDoctor(JSON.stringify(report), exitCode));
}

async function fallowReadiness(folder: string) {
  const { results } = await doctor(folder, cleanAudit);
  return results.find((result) => result.check === "fallow");
}

function unreadable(exitCode: number): CheckResult {
  return {
    status: "FAIL",
    check: "fallow",
    detail: `fallow doctor exited ${exitCode} without a readiness report. Repair: ${install}, then run node_modules/.bin/fallow doctor to read its error.`,
  };
}

const fallbackRepair =
  "Repair: run node_modules/.bin/fallow doctor for the details.";

describe("each check in a fallow doctor report", () => {
  const complete = { id: "cache", status: "warn", message: "Cache is cold." };

  function checkReported(check: unknown) {
    return fallowReadiness(reported({ status: "warn", checks: [check] }));
  }

  test.each([
    ["null", null],
    ["a string", "cache"],
    ["a number", 7],
    ["a list", ["cache"]],
  ])("%s is not a check", async (_kind, value) => {
    expect(await checkReported(value)).toStrictEqual(unreadable(0));
  });

  test.each(["id", "status", "message"])(
    "a check with no %s is refused",
    async (field) => {
      expect(
        await checkReported({ ...complete, [field]: undefined }),
      ).toStrictEqual(unreadable(0));
    },
  );

  test.each(["id", "status", "message"])(
    "a check whose %s is not text is refused",
    async (field) => {
      expect(await checkReported({ ...complete, [field]: 3 })).toStrictEqual(
        unreadable(0),
      );
    },
  );

  test("a check with no remediation keeps its three fields and has no repair", async () => {
    expect((await checkReported({ ...complete, ignored: true }))?.detail).toBe(
      `cache: Cache is cold. ${fallbackRepair}`,
    );
  });

  test("a remediation command becomes the repair", async () => {
    expect(
      (
        await checkReported({
          ...complete,
          remediation: { command: "fallow dead-code --quiet", cwd: "." },
        })
      )?.detail,
    ).toBe(
      "cache: Cache is cold. Repair: run fallow dead-code --quiet from the repository root.",
    );
  });

  test.each([
    ["null", null],
    ["a string", "fallow dead-code"],
    ["an object with no command", { cwd: "." }],
    ["an object whose command is not text", { command: 4 }],
  ])("a remediation that is %s gives no repair", async (_kind, remediation) => {
    expect((await checkReported({ ...complete, remediation }))?.detail).toBe(
      `cache: Cache is cold. ${fallbackRepair}`,
    );
  });
});

describe("a fallow doctor report", () => {
  const warned = {
    id: "cache",
    status: "warn",
    message: "Cache is cold.",
    remediation: { command: "fallow dead-code --quiet" },
  };

  test.each([
    ["malformed JSON", "{status:"],
    ["empty output", ""],
    ["a JSON null", "null"],
    ["a JSON number", "42"],
    ["a JSON string", '"pass"'],
    ["a JSON array", '[{"status":"pass","checks":[]}]'],
    ["no status", '{"checks":[]}'],
    ["a status that is not text", '{"status":1,"checks":[]}'],
    ["no checks", '{"status":"pass"}'],
    ["checks that are not a list", '{"status":"pass","checks":{}}'],
    ["checks that are null", '{"status":"pass","checks":null}'],
  ])("%s is not a readiness report", async (_kind, output) => {
    expect(await fallowReadiness(root(stub(output)))).toStrictEqual(
      unreadable(0),
    );
  });

  test("one malformed check makes the whole report unreadable", async () => {
    const folder = reported({
      status: "warn",
      checks: [warned, { id: "config", status: "fail" }],
    });

    expect(await fallowReadiness(folder)).toStrictEqual(unreadable(0));
  });

  test("a report with no checks is read with an empty list", async () => {
    expect(
      await fallowReadiness(reported({ status: "pass", checks: [] })),
    ).toStrictEqual({
      status: "ok",
      check: "fallow",
      detail: "fallow doctor passes.",
    });
  });

  test("each check is read in order with its repair, and other fields are dropped", async () => {
    const passed = { id: "root", status: "pass", message: "Root is readable." };
    const folder = reported({
      status: "warn",
      version: "3.43.2",
      checks: [passed, warned],
    });

    expect(await fallowReadiness(folder)).toStrictEqual({
      status: "WARN",
      check: "fallow",
      detail:
        "cache: Cache is cold. Repair: run fallow dead-code --quiet from the repository root.",
    });
  });
});

describe("the fallow readiness check", () => {
  test("a missing fallow binary fails with the install repair", async () => {
    expect(await fallowReadiness(root(null))).toStrictEqual({
      status: "FAIL",
      check: "fallow",
      detail: `node_modules/.bin/fallow is missing. Repair: ${install}.`,
    });
  });

  test("a passing report is ok whatever its checks say", async () => {
    const folder = reported({
      status: "pass",
      checks: [{ id: "cache", status: "fail", message: "Ignored." }],
    });

    expect(await fallowReadiness(folder)).toStrictEqual({
      status: "ok",
      check: "fallow",
      detail: "fallow doctor passes.",
    });
  });

  test("fallow runs doctor in the root with JSON output and no chatter, and stderr is ignored", async () => {
    const folder = root(
      '#!/bin/sh\necho "noise" >&2\necho "{\\"status\\":\\"warn\\",\\"checks\\":[{\\"id\\":\\"run\\",\\"status\\":\\"warn\\",\\"message\\":\\"$* in $(pwd)\\"}]}"\n',
    );

    expect(await fallowReadiness(folder)).toStrictEqual({
      status: "WARN",
      check: "fallow",
      detail: `run: doctor --format json --quiet in ${folder}. Repair: run node_modules/.bin/fallow doctor for the details.`,
    });
  });

  test("a warning with a remediation is a WARN naming that command", async () => {
    const folder = reported({
      status: "warn",
      checks: [
        { id: "root", status: "pass", message: "Root is readable." },
        {
          id: "cache",
          status: "warn",
          message: "Cache is cold",
          remediation: { command: "fallow dead-code --quiet" },
        },
      ],
    });

    expect(await fallowReadiness(folder)).toStrictEqual({
      status: "WARN",
      check: "fallow",
      detail:
        "cache: Cache is cold. Repair: run fallow dead-code --quiet from the repository root.",
    });
  });

  test("a message that already ends in a full stop gains no second one", async () => {
    const folder = reported({
      status: "warn",
      checks: [{ id: "cache", status: "warn", message: "Cache is cold." }],
    });

    expect((await fallowReadiness(folder))?.detail).toBe(
      "cache: Cache is cold. Repair: run node_modules/.bin/fallow doctor for the details.",
    );
  });

  test("a failing check is a FAIL and wins over an earlier warning", async () => {
    const folder = reported(
      {
        status: "fail",
        checks: [
          { id: "cache", status: "warn", message: "Cache is cold." },
          {
            id: "config",
            status: "fail",
            message: "The config could not be parsed",
            remediation: { command: "fallow init" },
          },
        ],
      },
      2,
    );

    expect(await fallowReadiness(folder)).toStrictEqual({
      status: "FAIL",
      check: "fallow",
      detail:
        "config: The config could not be parsed. Repair: run fallow init from the repository root.",
    });
  });

  test("a failing check without a remediation points at fallow doctor", async () => {
    const folder = reported(
      {
        status: "fail",
        checks: [{ id: "config", status: "fail", message: "Bad config." }],
      },
      2,
    );

    expect((await fallowReadiness(folder))?.detail).toBe(
      "config: Bad config. Repair: run node_modules/.bin/fallow doctor for the details.",
    );
  });

  test("a warn report whose checks hold no failure or warning names the status", async () => {
    const folder = reported({
      status: "warn",
      checks: [{ id: "root", status: "pass", message: "Root is readable." }],
    });

    expect(await fallowReadiness(folder)).toStrictEqual({
      status: "WARN",
      check: "fallow",
      detail:
        "fallow doctor reported warn. Repair: run node_modules/.bin/fallow doctor for the details.",
    });
  });

  test("a fail report with no checks is a FAIL naming the status", async () => {
    const folder = reported({ status: "fail", checks: [] }, 2);

    expect(await fallowReadiness(folder)).toStrictEqual({
      status: "FAIL",
      check: "fallow",
      detail:
        "fallow doctor reported fail. Repair: run node_modules/.bin/fallow doctor for the details.",
    });
  });

  test("a status other than pass or fail is only a WARN", async () => {
    const folder = reported({ status: "skipped", checks: [] });

    expect((await fallowReadiness(folder))?.status).toBe("WARN");
  });

  test.each([
    ["error text", "error: unknown command", 2],
    ["empty output", "", 1],
    ["a report with a malformed check", '{"status":"pass","checks":[{}]}', 0],
  ])(
    "%s is not a readiness report and names the exit code",
    async (_kind, body, exitCode) => {
      expect(await fallowReadiness(root(stub(body, exitCode)))).toStrictEqual(
        unreadable(exitCode),
      );
    },
  );
});

describe("doctor report and causes", () => {
  test("doctor returns results without writing to stdout and formatDoctorReport renders each line", async () => {
    const folder = testFolder("doctor-missing-modules-");
    folders.push(folder);
    writeFileSync(
      join(folder, "package.json"),
      JSON.stringify(bunSupportFloor(repoPin)),
    );
    const report = await doctor(folder);
    expect(report.ready).toBe(false);
    expect(report.results).toContainEqual({
      status: "FAIL",
      check: "toolchain",
      detail: `node_modules is missing. Repair: ${install}.`,
    });
    const text = formatDoctorReport(report);
    expect(text).toContain(
      `FAIL toolchain: node_modules is missing. Repair: ${install}.\n`,
    );
    expect(text).toContain("Done when bun run doctor passes.\n");
  });

  test("a failing report puts its failures and what ends them first, so a message cut short keeps them", () => {
    const warning = {
      status: "WARN",
      check: "telemetry",
      detail: "is on.",
    } as const;
    const failure = {
      status: "FAIL",
      check: "bun",
      detail: "is old.",
    } as const;
    expect(
      formatDoctorReport({ ready: false, results: [warning, failure] }),
    ).toBe(
      "FAIL bun: is old.\nDone when bun run doctor passes.\nWARN telemetry: is on.\n",
    );
    expect(formatDoctorReport({ ready: true, results: [warning] })).toBe(
      "WARN telemetry: is on.\n",
    );
  });

  test("cliCauses declares DOMAIN_DOCTOR_CHECK_FAILED as a data-carrying domain refusal", () => {
    expect(cliCauses.DOMAIN_DOCTOR_CHECK_FAILED).toEqual({
      outcome: "refused",
      transactionState: "unchanged",
      failureClass: "domain",
      exitCode: 3,
      retryable: false,
      guidance: "next",
      carriesData: true,
    });
  });

  test("runFrontDoor is exported from src/cli.ts", () => {
    expect(typeof runFrontDoor).toBe("function");
  });
});
