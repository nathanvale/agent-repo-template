import { expect, test } from "bun:test";
import { CliError, writeCliError } from "../../../src/shared/cli-error.ts";
import { streamWrites } from "../../support/stream-writes.ts";

const captureStream = streamWrites();

test("writeCliError, the sink bootstrap and upgrade keep because it carries the kernel's --json envelope, names a cause and a Repair for an error with no message", () => {
  const plain = captureStream(process.stderr);
  expect(writeCliError(new Error(""), false)).toBe(1);
  expect(plain()).toBe(
    "it failed and gave no message\nRepair: correct what the message names, then rerun the same command\n",
  );
});

test("writeCliError's --json envelope names a cause and a Repair for an error with no message", () => {
  const json = captureStream(process.stderr);
  writeCliError(new Error("  "), true);
  expect(JSON.parse(json())).toMatchObject({
    status: "refused",
    error: {
      code: "runtime_failure",
      message: "it failed and gave no message",
      repair: "correct what the message names, then rerun the same command",
    },
  });
});

test("writeCliError prints a nested CliError cause chain in order in plain stderr", () => {
  const root = new Error("root disk failure");
  const middle = new Error("middle read failure", { cause: root });
  const outer = new CliError(
    "read_failed",
    "outer command failed",
    "check disk permissions, then rerun",
    2,
    false,
    { cause: middle },
  );

  const plain = captureStream(process.stderr);
  expect(writeCliError(outer, false)).toBe(2);
  expect(plain()).toBe(
    [
      "outer command failed",
      "Cause: middle read failure",
      "Cause: root disk failure",
      "Repair: check disk permissions, then rerun",
      "",
    ].join("\n"),
  );
});

test("writeCliError includes a nested CliError cause chain in order in the JSON envelope", () => {
  const root = new Error("root disk failure");
  const middle = new Error("middle read failure", { cause: root });
  const outer = new CliError(
    "read_failed",
    "outer command failed",
    "check disk permissions, then rerun",
    2,
    false,
    { cause: middle },
  );

  const json = captureStream(process.stderr);
  expect(writeCliError(outer, true)).toBe(2);
  expect(JSON.parse(json())).toEqual({
    schemaVersion: 1,
    status: "refused",
    error: {
      code: "read_failed",
      message: "outer command failed",
      repair: "check disk permissions, then rerun",
      retrySafe: false,
      causes: ["middle read failure", "root disk failure"],
    },
  });
});

test("writeCliError preserves the cause chain when wrapping a non-CliError error", () => {
  const inner = new Error("underlying EACCES");
  const outer = new Error("failed to open config", { cause: inner });

  const json = captureStream(process.stderr);
  expect(writeCliError(outer, true)).toBe(1);
  expect(JSON.parse(json())).toMatchObject({
    status: "refused",
    error: {
      code: "runtime_failure",
      message: "failed to open config",
      causes: ["underlying EACCES"],
    },
  });
});

test("writeCliError prints a bounded chain for a cause cycle", () => {
  const first = new Error("cycle one");
  const second = new Error("cycle two", { cause: first });
  Object.defineProperty(first, "cause", { value: second });
  const cyclic = new CliError("cyclic", "outer cycle", "repair", 1, false, {
    cause: first,
  });

  const cyclicJson = captureStream(process.stderr);
  writeCliError(cyclic, true);
  expect(JSON.parse(cyclicJson())).toMatchObject({
    error: {
      causes: ["cycle one", "cycle two"],
    },
  });
});

test("writeCliError truncates deep cause chains at the depth limit", () => {
  let deep: Error = new Error("cause 10");
  for (let i = 9; i >= 1; i--) {
    deep = new Error(`cause ${String(i)}`, { cause: deep });
  }
  const deepCli = new CliError("deep", "outer deep", "repair", 1, false, {
    cause: deep,
  });

  const deepJson = captureStream(process.stderr);
  writeCliError(deepCli, true);
  expect(JSON.parse(deepJson())).toMatchObject({
    error: {
      causes: [
        "cause 1",
        "cause 2",
        "cause 3",
        "cause 4",
        "cause 5",
        "cause 6",
        "cause 7",
        "cause 8",
        "further causes omitted",
      ],
    },
  });
});

test("writeCliError formats a string cause as a readable value", () => {
  const withString = new CliError("str", "outer str", "repair", 1, false, {
    cause: "raw string cause",
  });
  const strJson = captureStream(process.stderr);
  writeCliError(withString, true);
  expect(JSON.parse(strJson())).toMatchObject({
    error: { causes: ["raw string cause"] },
  });
});

test("writeCliError formats an object cause as a readable value", () => {
  const withObject = new CliError("obj", "outer obj", "repair", 1, false, {
    cause: { code: "EACCES", path: "config.json" },
  });
  const objJson = captureStream(process.stderr);
  writeCliError(withObject, true);
  expect(JSON.parse(objJson())).toMatchObject({
    error: { causes: ['{"code":"EACCES","path":"config.json"}'] },
  });
});
