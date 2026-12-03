import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { cliCauses } from "../../../src/causes.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { plantedFaultAddCommand } from "../../../src/planted-faults/add-command.ts";
import { pendingIdentity } from "../../../src/state-home.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { commit, initRepository } from "../../support/git-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";
import { toolEnv } from "../../support/tool-env.ts";

const cli = join(ROOT, "src", "cli.ts");

function runCli(
  args: readonly string[],
  extraEnv?: Readonly<Record<string, string>>,
) {
  const ran = Bun.spawnSync([process.execPath, cli, ...args], {
    ...(extraEnv === undefined ? {} : { env: toolEnv(extraEnv) }),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 60_000,
  });
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
  };
}

function writeCorruptStateStore(stateHome: string): void {
  mkdirSync(join(stateHome, "coordination"), {
    recursive: true,
    mode: 0o700,
  });
  mkdirSync(join(stateHome, "staging"), { recursive: true, mode: 0o700 });
  mkdirSync(join(stateHome, "operations", "unexpected-entry"), {
    recursive: true,
    mode: 0o700,
  });
  chmodSync(stateHome, 0o700);
  chmodSync(join(stateHome, "operations"), 0o700);
  const formatBody = JSON.stringify({
    journal: "contract3.state",
    format: 1,
    kind: "format",
  });
  const formatDigest = createHash("sha256")
    .update("format\n")
    .update(formatBody)
    .digest("hex");
  writeFileSync(
    join(stateHome, "format"),
    `C3S1 format ${String(Buffer.byteLength(formatBody)).padStart(10, "0")} ${formatDigest}\n${formatBody}\n`,
  );
}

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
    const refused = runCli(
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
    expect(refused.exitCode).toBe(3);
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
      expect(detailed.exitCode).toBe(3);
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
