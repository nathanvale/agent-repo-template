import { expect, test } from "bun:test";
import { spawnBounded } from "../../support/process.ts";
import { testFolder } from "../../support/test-folder.ts";

function failure(run: Promise<unknown>): Promise<string> {
  return run.then(
    () => "exited",
    (error: unknown) => String(error),
  );
}

test("spawnBounded freezes a child that is still running when its bound passes, and names it", async () => {
  const outcome = await failure(
    spawnBounded(["sh", "-c", "sleep 31; true"], {
      boundMilliseconds: 300,
      processGroup: true,
    }),
  );

  expect(outcome).toStartWith(
    "TimeoutError: sh -c sleep 31; true did not exit within 300 ms.\nProcesses left when the bound passed:\n",
  );
  expect(outcome).toMatch(
    /\n\d+ +\d+ +\d+ +T\S* +[\d:.-]+ +sh -c sleep 31; true/,
  );
  expect(outcome).not.toContain("had exited");
}, 10_000);

test("spawnBounded names the process that outlives an exited child and holds its output open", async () => {
  const outcome = await failure(
    spawnBounded(["sh", "-c", "sleep 32 & exit 0"], {
      boundMilliseconds: 300,
      processGroup: true,
    }),
  );

  expect(outcome).toContain("did not exit within 300 ms.\n");
  expect(outcome).toMatch(/\n\d+ had exited\n/);
  expect(outcome).toMatch(/\n\d+ +\d+ +\d+ +\S+ +[\d:.-]+ +sleep 32/);
}, 10_000);

test("spawnBounded returns the output and exit code of a child inside its bound", async () => {
  expect(
    await spawnBounded(["sh", "-c", "printf out; printf err >&2; exit 3"]),
  ).toEqual({ stdout: "out", stderr: "err", exit: 3 });
});

test("spawnBounded still stops the child and says why when ps cannot start", async () => {
  const path = process.env.PATH;
  process.env.PATH = testFolder("spawn-bounded-no-ps-");
  try {
    const outcome = await failure(
      spawnBounded(["/bin/sh", "-c", "/bin/sleep 33"], {
        boundMilliseconds: 300,
        processGroup: true,
        env: { PATH: "/bin:/usr/bin" },
      }),
    );

    expect(outcome).toBe(
      "TimeoutError: /bin/sh -c /bin/sleep 33 did not exit within 300 ms.\nProcesses left when the bound passed: unknown, because ps could not start or did not answer within 10000 ms.",
    );
  } finally {
    process.env.PATH = path;
  }
}, 10_000);

test("spawnBounded with no env drops the caller's repository location variables and keeps the rest", async () => {
  const names = ["GIT_DIR", "GIT_INDEX_FILE", "SPAWN_BOUNDED_KEPT"] as const;
  const held = names.map((name) => process.env[name]);
  process.env.GIT_DIR = "/elsewhere/.git";
  process.env.GIT_INDEX_FILE = "/elsewhere/.git/index";
  process.env.SPAWN_BOUNDED_KEPT = "kept";
  try {
    expect(
      await spawnBounded([
        "sh",
        "-c",
        'printf "%s %s %s" "${GIT_DIR-unset}" "${GIT_INDEX_FILE-unset}" "${SPAWN_BOUNDED_KEPT-unset}"',
      ]),
    ).toEqual({ stdout: "unset unset kept", stderr: "", exit: 0 });
  } finally {
    names.forEach((name, index) => {
      const value = held[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
});
