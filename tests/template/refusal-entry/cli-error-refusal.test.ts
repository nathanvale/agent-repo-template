import { expect, test } from "bun:test";
import { writeCliError } from "../../../src/shared/cli-error.ts";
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
