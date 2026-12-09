import { expect, test } from "bun:test";
import { join } from "node:path";
import { failedTasksOf, summaryFileOf } from "../../../src/turbo/rules.ts";
import {
  boundedMessage,
  failureWords,
  missingMessage,
  totalsOf,
} from "../../../src/turbo/turbo.ts";

const repair = "fix it, then run the same tasks again.";

test("a summary's failed tasks keep their package, task and log file, and a root task is named //", () => {
  const summary = {
    tasks: [
      {
        package: "app",
        task: "test",
        logFile: ".turbo/a.log",
        execution: { exitCode: 1 },
      },
      { task: "build", logFile: ".turbo/b.log", execution: { exitCode: 2 } },
      { task: "lint", logFile: ".turbo/c.log", execution: { exitCode: 0 } },
      { task: "types", execution: { exitCode: null } },
    ],
  };
  expect(failedTasksOf(summary)).toEqual([
    { packageName: "app", task: "test", logFile: ".turbo/a.log" },
    { packageName: "//", task: "build", logFile: ".turbo/b.log" },
  ]);
  expect(failedTasksOf(undefined)).toEqual([]);
  expect(failedTasksOf({ tasks: "none" })).toEqual([]);
});

test("a failure is worded with each task and log, or with the reason no task can be named", () => {
  expect(
    failureWords(
      [{ packageName: "//", task: "test", logFile: "/x/test.log" }],
      null,
    ),
  ).toBe("//#test (log: /x/test.log)");
  expect(failureWords([], "turbo wrote no run summary")).toBe(
    "turbo wrote no run summary",
  );
  expect(failureWords([], null)).toContain("turbo named no failed task");
});

test("the message is under 1,900 characters whatever the lead and the output, and always ends with the repair", () => {
  for (const [lead, output] of [
    ["short lead", "x".repeat(10_000)],
    ["y".repeat(5_000), "x".repeat(10_000)],
    ["short lead", ""],
    ["short lead", "a few words"],
  ] as const) {
    const message = boundedMessage(lead, output, repair);
    expect(message.length).toBeLessThanOrEqual(1_900);
    expect(message.endsWith(`Repair: ${repair}`)).toBe(true);
  }
});

test("a missing-program message stays under 1,900 characters with its cause and Repair, and a short one is kept whole", () => {
  const invocation = `turbo run test ${Array.from({ length: 8 }, () => `--filter=${"f".repeat(256)}`).join(" ")}`;
  const long = missingMessage(invocation, "turbo does not exist", repair);
  expect(long.length).toBeLessThanOrEqual(1_900);
  expect(long).toContain(": turbo does not exist. Repair: ");
  expect(long.endsWith(`Repair: ${repair}`)).toBe(true);
  expect(
    missingMessage("turbo run test", "x".repeat(5_000), repair).length,
  ).toBeLessThanOrEqual(1_900);
  expect(missingMessage("turbo run test", "gone", repair)).toBe(
    `Cannot run turbo run test: gone. Repair: ${repair}`,
  );
});

test("the summary file is read whole when its folder holds a space", () => {
  const file = join("task fixture", ".turbo", "runs", "abc.json");
  expect(summaryFileOf(`Summary:    ${file}`)).toBe(file);
});

test("the summary file and the totals are read from turbo's own output lines", () => {
  const output = [
    " Tasks:    1 successful, 1 total",
    "Cached:    1 cached, 1 total",
    "  Time:    9ms >>> FULL TURBO",
    "Summary:    /x/.turbo/runs/abc.json",
  ].join("\n");
  expect(summaryFileOf(output)).toBe("/x/.turbo/runs/abc.json");
  expect(summaryFileOf("nothing here")).toBeUndefined();
  expect(totalsOf(output)).toBe(
    "Tasks: 1 successful, 1 total; Cached: 1 cached, 1 total; Time: 9ms >>> FULL TURBO",
  );
});
