import { describe, expect, test } from "bun:test";
import type { Verdict } from "../../../src/planted-faults/verdict.ts";
import {
  replayOutput,
  report,
  stepLimitMilliseconds,
} from "../../../src/planted-faults/replay.ts";
import {
  captured,
  sample,
  stepVariable,
} from "../../support/planted-fault-in-process-fixture.ts";

describe("stepLimitMilliseconds", () => {
  test.each([
    ["unset", {}],
    ["empty", { [stepVariable]: "" }],
  ])("gives 300 s when the variable is %s", (_name, env) => {
    expect(stepLimitMilliseconds(env)).toBe(300_000);
  });

  test.each([
    ["10", 10_000],
    ["2.5", 2_500],
    ["0.001", 1],
    ["1e3", 1_000_000],
  ])("reads %s seconds as %d ms", (given, milliseconds) => {
    expect(stepLimitMilliseconds({ [stepVariable]: given })).toBe(milliseconds);
  });

  test.each(["0", "-1", "abc", "Infinity", "NaN", " "])(
    "refuses %j and names the repair",
    (given) => {
      expect(() => stepLimitMilliseconds({ [stepVariable]: given })).toThrow(
        `${stepVariable} is '${given}'. Repair: set it to a positive number of seconds, or unset it for 300 s.`,
      );
    },
  );

  test("quotes a single quote in the refused value", () => {
    expect(() => stepLimitMilliseconds({ [stepVariable]: "it's" })).toThrow(
      `${stepVariable} is 'it'\\''s'.`,
    );
  });

  test("reads the given environment, not the process's own", () => {
    const own = process.env[stepVariable];

    expect(stepLimitMilliseconds({ [stepVariable]: "4" })).toBe(4_000);
    expect(process.env[stepVariable]).toBe(own);
  });
});

describe("report", () => {
  const done = "Done when bun run fault-replay abc1234-limit passes.";
  const shown = "bun test ./tests/limit.test.ts -t '^L\\.refuses '";
  const repair =
    "Repair: make that test pass without the patch, and fail by its own check with it, not by a timeout or a test file that does not load.";

  async function reported(verdict: Verdict, seconds = 12.34, limit = 2_500) {
    const { result, stdout, stderr } = await captured(() =>
      report(sample, verdict, seconds, limit),
    );
    expect(result).toBeUndefined();
    expect(stderr).toBe("");
    return stdout;
  }

  test("KILLED lists the failing tests in order", async () => {
    expect(await reported({ kind: "KILLED", failing: ["L.a", "L.b"] })).toBe(
      "KILLED abc1234-limit in 12.3 s. Failed: L.a | L.b\n",
    );
  });

  test("BROKEN with the patch applied names the cause, prints the output and the repair", async () => {
    const cause =
      "fails with the patch applied, but its test file did not load, so the planted fault shows nothing.";

    expect(
      await reported({ kind: "BROKEN", cause, output: "error: x" }, 0.04),
    ).toBe(
      `BROKEN abc1234-limit in 0.0 s. ${shown} ${cause}\n` +
        "error: x\n" +
        `${repair} ${done}\n`,
    );
  });

  test("SURVIVED names the passing command and the repair", async () => {
    expect(await reported({ kind: "SURVIVED" })).toBe(
      `SURVIVED abc1234-limit in 12.3 s. ${shown} passed with ${sample.patch} applied, so no test catches this planted fault.\n` +
        `Repair: change tests/limit.test.ts so that test fails with the patch applied. ${done}\n`,
    );
  });

  test("STALE prints the apply output, then how to plant the fault again", async () => {
    expect(await reported({ kind: "STALE", output: "error: no match" })).toBe(
      `STALE abc1234-limit in 12.3 s. ${sample.patch} no longer applies at this head.\n` +
        "error: no match\n" +
        `Repair: plant the fault again by hand, run git diff -- <each file you edited> > '${sample.patch}', then undo the planted edit. ${done}\n`,
    );
  });

  test("STALE does not add a second newline to output that ends with one", async () => {
    expect(
      await reported({ kind: "STALE", output: "error: no match\n" }),
    ).toContain("applies at this head.\nerror: no match\nRepair: plant");
  });

  test("BROKEN prints the cause, the failing output and the repair", async () => {
    const cause =
      "fails without the patch, so the planted fault shows nothing.";

    expect(
      await reported({ kind: "BROKEN", cause, output: "(fail) L.red" }),
    ).toBe(
      `BROKEN abc1234-limit in 12.3 s. ${shown} ${cause}\n` +
        "(fail) L.red\n" +
        `${repair} ${done}\n`,
    );
  });

  test("BROKEN does not add a second newline to output that ends with one", async () => {
    expect(
      await reported({
        kind: "BROKEN",
        cause: "shows nothing.",
        output: "(fail) L.red\n",
      }),
    ).toContain("shows nothing.\n(fail) L.red\nRepair: make");
  });

  test("TIMEOUT names the step, the limit in seconds and the variable", async () => {
    expect(await reported({ kind: "TIMEOUT", step: "bun install" })).toBe(
      "TIMEOUT abc1234-limit in 12.3 s. bun install did not finish within 2.5 s, so the planted fault has no verdict.\n" +
        `Repair: run that step by hand to see where it hangs, or raise ${stepVariable}. ${done}\n`,
    );
  });

  test("quotes a single quote in the title of the shown command", async () => {
    const { stdout } = await captured(() =>
      report({ ...sample, title: "it's" }, { kind: "SURVIVED" }, 1, 1_000),
    );

    expect(stdout).toContain("-t 'it'\\''s' passed with");
  });
});

describe("replayOutput", () => {
  const kernelLineLimit = 2_000;
  const killed = (index: number) => ({
    kind: "KILLED" as const,
    text: `KILLED k${String(index)}-limit in 0.6 s. Failed: ${"a test title ".repeat(6)}\n`,
  });
  const failing = (kind: "SURVIVED" | "STALE" | "BROKEN" | "TIMEOUT") => ({
    kind,
    text: [
      `${kind} f-${kind.toLowerCase()} in 3.3 s. A cause on its first line.`,
      "x".repeat(900),
      `Repair: a repair. Done when bun run fault-replay f-${kind.toLowerCase()} passes.`,
      "",
    ].join("\n"),
  });
  const summary = "3 of 7 planted faults KILLED in 9.0 s, 1.3 s per fault.\n";
  const kinds = ["SURVIVED", "STALE", "BROKEN", "TIMEOUT"] as const;
  const runs = Array.from({ length: 40 }, (_, run) => {
    const reports: { kind: Verdict["kind"]; text: string }[] = Array.from(
      { length: 1 + ((run * 7) % 60) },
      (_, index) => killed(index),
    );
    const chosen = kinds.slice(0, 1 + (run % kinds.length));
    for (const [at, kind] of chosen.entries())
      reports.splice(
        (run * 13 + at * 29) % (reports.length + 1),
        0,
        failing(kind),
      );
    return [run, reports, chosen] as const;
  });

  test.each(runs)(
    "run %d names every verdict that is not KILLED, and the count line, within the kernel's one-line limit",
    (_run, reports, chosen) => {
      const shown = replayOutput(reports, [summary])
        .replaceAll("\n", " ")
        .slice(0, kernelLineLimit);
      for (const kind of chosen)
        expect(shown).toContain(`${kind} f-${kind.toLowerCase()} in 3.3 s.`);
      expect(shown).toContain(summary.trim());
    },
  );

  test("keeps the count line inside the kernel's one-line limit when many verdicts are not KILLED", () => {
    const reports = Array.from({ length: 40 }, () => failing("SURVIVED"));
    const shown = replayOutput(reports, [summary])
      .replaceAll("\n", " ")
      .slice(0, kernelLineLimit);
    expect(shown).toContain(summary.trim());
  });

  test("keeps every report whole and in order when all are KILLED", () => {
    const reports = [killed(1), killed(2)];
    expect(replayOutput(reports, [summary])).toBe(
      `${killed(1).text}${killed(2).text}${summary}`,
    );
  });
});
