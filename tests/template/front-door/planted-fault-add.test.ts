import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { plantedFaultAddCommand } from "../../../src/planted-faults/command.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import { commit, initRepository } from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { runFrontDoor, writeCorruptStateStore } from "./front-door-fixture.ts";

test("planted-fault add reads fault-records inside the transaction so concurrent adds keep both records", async () => {
  const scratch = testFolder("front-door-planted-fault-concurrent-");
  try {
    const repo = join(scratch, "repo");
    const stateHome = join(scratch, "state");
    initRepository(repo);
    commit(repo, "base", {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      "src/alpha.ts": "export const alpha = 0;\n",
      "src/beta.ts": "export const beta = 0;\n",
    });
    const fixAlpha = commit(repo, "fix: guard alpha", {
      "src/alpha.ts": "export const alpha = 1;\n",
      "tests/alpha.test.ts":
        'import { expect, test } from "bun:test";\ntest("alpha", () => expect(1).toBe(1));\n',
    });
    const fixBeta = commit(repo, "fix: guard beta", {
      "src/beta.ts": "export const beta = 1;\n",
      "tests/beta.test.ts":
        'import { expect, test } from "bun:test";\ntest("beta", () => expect(1).toBe(1));\n',
    });

    const realState = stateAddon({ root: stateHome, report: pendingIdentity });
    const buildContract = (state: ReturnType<typeof stateAddon>) =>
      contractFor({
        cli: "bun-typescript-template",
        causes: cliCauses,
        installedAddons: ["state"],
        state: state.descriptor,
        commands: [
          plantedFaultAddCommand(state, stateHome),
          pendingCommand(state, stateHome),
        ],
      });

    const runWith = (
      state: ReturnType<typeof stateAddon>,
      argv: readonly string[],
    ) =>
      runInProcess(buildContract(state), {
        emergencyRecord: state.emergencyRecord,
      })(argv);

    let interleaved = false;
    const wrappedState: ReturnType<typeof stateAddon> = {
      ...realState,
      transaction: async (capability, declaration, work) => {
        if (!interleaved) {
          interleaved = true;
          const first = await runWith(realState, [
            "planted-fault",
            "add",
            fixAlpha,
            "src/alpha.ts",
            "tests/alpha.test.ts",
            "alpha",
            "--root",
            repo,
            "--json",
          ]);
          expect(first.kind).toBe("envelope");
          if (first.kind === "envelope")
            expect(first.exitCode, JSON.stringify(first.envelope)).toBe(0);
        }
        return realState.transaction(capability, declaration, work);
      },
    };

    const second = await runWith(wrappedState, [
      "planted-fault",
      "add",
      fixBeta,
      "src/beta.ts",
      "tests/beta.test.ts",
      "beta",
      "--root",
      repo,
      "--json",
    ]);
    expect(second.kind).toBe("envelope");
    if (second.kind === "envelope")
      expect(second.exitCode, JSON.stringify(second.envelope)).toBe(0);

    const recordsDir = join(repo, "tests", "planted-faults", "fault-records");
    const saved = readdirSync(recordsDir)
      .toSorted()
      .map(
        (name) =>
          JSON.parse(readFileSync(join(recordsDir, name), "utf8")) as {
            readonly id: string;
          },
      );
    expect(saved.map(({ id }) => id)).toEqual(
      [`${fixAlpha}-alpha`, `${fixBeta}-beta`].toSorted(),
    );

    const duplicate = await runWith(realState, [
      "planted-fault",
      "add",
      fixBeta,
      "src/beta.ts",
      "tests/beta.test.ts",
      "beta",
      "--root",
      repo,
      "--json",
    ]);
    expect(duplicate.kind).toBe("envelope");
    if (duplicate.kind === "envelope") {
      expect(duplicate.exitCode, JSON.stringify(duplicate.envelope)).toBe(3);
      expect(duplicate.envelope.result.causeCode).toBe(
        "DOMAIN_PLANTED_FAULT_DUPLICATE",
      );
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("planted-fault add preserves a corrupt state store reason, detail and matching Repair", async () => {
  const scratch = testFolder("front-door-planted-fault-corrupt-state-");
  try {
    const repo = join(scratch, "repo");
    const stateHome = join(scratch, "state");
    initRepository(repo);
    commit(repo, "base", {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      "src/alpha.ts": "export const alpha = 0;\n",
    });
    const fixSha = commit(repo, "fix: guard alpha", {
      "src/alpha.ts": "export const alpha = 1;\n",
      "tests/alpha.test.ts":
        'import { expect, test } from "bun:test";\ntest("alpha", () => expect(1).toBe(1));\n',
    });
    writeCorruptStateStore(stateHome);
    const refused = runFrontDoor(
      [
        "planted-fault",
        "add",
        fixSha,
        "src/alpha.ts",
        "tests/alpha.test.ts",
        "alpha",
        "--root",
        repo,
        "--json",
      ],
      { TEMPLATE_STATE_HOME: stateHome },
    );
    expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(3);
    const body: unknown = JSON.parse(refused.stdout);
    expect(Reflect.get(Object(body), "result")).toMatchObject({
      causeCode: "DOMAIN_PLANTED_FAULT_UNAVAILABLE",
      outcome: "refused",
      transactionState: "unchanged",
    });
    const message = String(Reflect.get(Object(body), "message"));
    expect(message).toContain("store-corrupt");
    expect(message).toContain("Repair:");
    expect(message).toContain("corrupt");
    expect(message).toContain("bun run planted-fault:add");
    expect(message).not.toContain("writable folder");

    const realState = stateAddon({ root: stateHome, report: pendingIdentity });
    const detailedState: ReturnType<typeof stateAddon> = {
      ...realState,
      transaction: async (capability, declaration, work) => {
        const outcome = await realState.transaction(
          capability,
          declaration,
          work,
        );
        if (outcome.kind === "unavailable")
          return { ...outcome, detail: "corrupt journal header" };
        return outcome;
      },
    };
    const detailed = await runInProcess(
      contractFor({
        cli: "bun-typescript-template",
        causes: cliCauses,
        installedAddons: ["state"],
        state: detailedState.descriptor,
        commands: [
          plantedFaultAddCommand(detailedState, stateHome),
          pendingCommand(detailedState, stateHome),
        ],
      }),
      { emergencyRecord: detailedState.emergencyRecord },
    )([
      "planted-fault",
      "add",
      fixSha,
      "src/alpha.ts",
      "tests/alpha.test.ts",
      "alpha",
      "--root",
      repo,
      "--json",
    ]);
    expect(detailed.kind).toBe("envelope");
    if (detailed.kind === "envelope") {
      expect(detailed.exitCode, JSON.stringify(detailed.envelope)).toBe(3);
      expect(detailed.envelope.result.causeCode).toBe(
        "DOMAIN_PLANTED_FAULT_UNAVAILABLE",
      );
      expect(detailed.envelope.message).toContain(
        "unavailable (store-corrupt: corrupt journal header)",
      );
      expect(detailed.envelope.message).toContain("corrupt");
      expect(detailed.envelope.message).not.toContain("writable folder");
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("planted-fault add carries the write error message when writing the patch or fault records fails", () => {
  const scratch = testFolder("front-door-planted-fault-write-error-");
  const patchDir = join(
    scratch,
    "repo-patch",
    "tests",
    "planted-faults",
    "patches",
  );
  const recordsDir = join(
    scratch,
    "repo-records",
    "tests",
    "planted-faults",
    "fault-records",
  );
  try {
    const repoPatch = join(scratch, "repo-patch");
    const statePatch = join(scratch, "state-patch");
    initRepository(repoPatch);
    commit(repoPatch, "base", {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      "src/alpha.ts": "export const alpha = 0;\n",
    });
    const fixPatch = commit(repoPatch, "fix: guard alpha", {
      "src/alpha.ts": "export const alpha = 1;\n",
      "tests/alpha.test.ts":
        'import { expect, test } from "bun:test";\ntest("alpha", () => expect(1).toBe(1));\n',
    });
    mkdirSync(patchDir, { recursive: true });
    chmodSync(patchDir, 0o555);
    const patchFailed = runFrontDoor(
      [
        "planted-fault",
        "add",
        fixPatch,
        "src/alpha.ts",
        "tests/alpha.test.ts",
        "alpha",
        "--root",
        repoPatch,
        "--json",
      ],
      { TEMPLATE_STATE_HOME: statePatch },
    );
    expect(
      patchFailed.exitCode,
      `${patchFailed.stderr}${patchFailed.stdout}`,
    ).toBe(3);
    const patchBody: unknown = JSON.parse(patchFailed.stdout);
    expect(Reflect.get(Object(patchBody), "result")).toMatchObject({
      causeCode: "DOMAIN_PLANTED_FAULT_UNCONFIRMED",
      outcome: "failed",
      transactionState: "unknown",
    });
    const patchMessage = String(Reflect.get(Object(patchBody), "message"));
    expect(patchMessage).toMatch(/EACCES|permission denied/i);
    expect(patchMessage).toContain("Repair:");

    const repoRecords = join(scratch, "repo-records");
    const stateRecords = join(scratch, "state-records");
    initRepository(repoRecords);
    commit(repoRecords, "base", {
      "package.json": JSON.stringify({ name: "fixture", private: true }),
      "src/beta.ts": "export const beta = 0;\n",
    });
    const fixRecords = commit(repoRecords, "fix: guard beta", {
      "src/beta.ts": "export const beta = 1;\n",
      "tests/beta.test.ts":
        'import { expect, test } from "bun:test";\ntest("beta", () => expect(1).toBe(1));\n',
    });
    mkdirSync(recordsDir, {
      recursive: true,
    });
    chmodSync(recordsDir, 0o555);
    const recordsFailed = runFrontDoor(
      [
        "planted-fault",
        "add",
        fixRecords,
        "src/beta.ts",
        "tests/beta.test.ts",
        "beta",
        "--root",
        repoRecords,
        "--json",
      ],
      { TEMPLATE_STATE_HOME: stateRecords },
    );
    expect(
      recordsFailed.exitCode,
      `${recordsFailed.stderr}${recordsFailed.stdout}`,
    ).toBe(3);
    const recordsBody: unknown = JSON.parse(recordsFailed.stdout);
    expect(Reflect.get(Object(recordsBody), "result")).toMatchObject({
      causeCode: "DOMAIN_PLANTED_FAULT_UNCONFIRMED",
      outcome: "failed",
      transactionState: "unknown",
    });
    const recordsMessage = String(Reflect.get(Object(recordsBody), "message"));
    expect(recordsMessage).toMatch(/EACCES|permission denied/i);
    expect(recordsMessage).toContain("Repair:");
  } finally {
    if (existsSync(patchDir)) chmodSync(patchDir, 0o755);
    if (existsSync(recordsDir)) chmodSync(recordsDir, 0o755);
    rmSync(scratch, { recursive: true, force: true });
  }
});
