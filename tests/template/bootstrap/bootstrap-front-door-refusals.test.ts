import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, cp, mkdir, rm, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { bootstrapCommand } from "../../../src/bootstrap/command.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import {
  ROOT,
  bootstrapCliFixture,
  runCommand,
} from "../../support/bootstrap-cli-fixture.ts";
import { siblingKernel } from "../../support/kernel-sibling.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

function frontDoorEnv(
  stateHome: string,
  extra: Readonly<Record<string, string | undefined>> = {},
): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    XDG_STATE_HOME: stateHome,
    KERNEL_REPOSITORY: siblingKernel(ROOT, process.env),
    ...extra,
  };
  delete env.TEMPLATE_STATE_HOME;
  return env;
}

function envelopeOf(stdout: string): {
  readonly message: string;
  readonly result: unknown;
  readonly data: unknown;
} {
  const parsed: unknown = JSON.parse(stdout);
  const result: unknown = Reflect.get(Object(parsed), "result");
  const data: unknown = Reflect.get(Object(result), "data");
  return {
    message: String(Reflect.get(Object(parsed), "message")),
    result,
    data,
  };
}

async function pendingUnfinished(
  cwd: string,
  stateHome: string,
): Promise<unknown> {
  const pending = await runCommand(
    cwd,
    [process.execPath, "run", "--silent", "pending", "--json"],
    frontDoorEnv(stateHome),
  );
  expect(pending.exitCode, `${pending.stderr}${pending.stdout}`).toBe(0);
  const { data } = envelopeOf(pending.stdout);
  const unfinished: unknown = Reflect.get(Object(data), "unfinished");
  return unfinished;
}

describe("front-door bootstrap staging and pre-install refusals", () => {
  test(
    "refuses a read-only parent folder with the permission error, leaves no pending case, and bootstraps after fixing permissions",
    async () => {
      const root = temporaryRoot();
      const stateHome = join(root, "state");
      const readOnlyParent = join(root, "ro");
      const destination = join(readOnlyParent, "new");
      const packet = join(root, "packet.md");
      await mkdir(readOnlyParent, { recursive: true });
      writeFileSync(packet, "# Packet\n");
      await chmod(readOnlyParent, 0o555);
      try {
        const refused = await runCommand(
          ROOT,
          [
            process.execPath,
            "run",
            "--silent",
            "bootstrap",
            "--destination",
            destination,
            "--source-packet",
            packet,
            "--json",
          ],
          frontDoorEnv(stateHome),
        );
        expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(3);
        const body = envelopeOf(refused.stdout);
        expect(body.result).toMatchObject({
          causeCode: "DOMAIN_BOOTSTRAP_REFUSED",
          outcome: "refused",
          transactionState: "unchanged",
        });
        expect(body.message).toMatch(/EACCES|permission denied/i);
        expect(body.message).toContain("Repair:");
        expect(await pendingUnfinished(ROOT, stateHome)).toEqual([]);

        await chmod(readOnlyParent, 0o755);
        const retried = await runCommand(
          ROOT,
          [
            process.execPath,
            "run",
            "--silent",
            "bootstrap",
            "--destination",
            destination,
            "--source-packet",
            packet,
            "--json",
          ],
          frontDoorEnv(stateHome),
        );
        expect(retried.exitCode, `${retried.stderr}${retried.stdout}`).toBe(0);
        expect(envelopeOf(retried.stdout).result).toMatchObject({
          causeCode: "SUCCESS_COMPLETED",
          outcome: "success",
        });
        expect(existsSync(join(destination, "package.json"))).toBe(true);
      } finally {
        await chmod(readOnlyParent, 0o755).catch(() => undefined);
      }
    },
    processWatchdog(2),
  );

  test(
    "refuses a template archive copy with no git, names the git cause and Repair line, and leaves no pending case",
    async () => {
      const root = temporaryRoot();
      const stateHome = join(root, "state");
      const archive = join(root, "archive");
      const destination = join(root, "from-archive");
      const packet = join(root, "packet.md");
      await mkdir(archive, { recursive: true });
      writeFileSync(packet, "# Packet\n");
      const archived = await runCommand(ROOT, [
        "sh",
        "-c",
        'git archive HEAD | tar -x -C "$1"',
        "sh",
        archive,
      ]);
      expect(archived.exitCode, `${archived.stderr}${archived.stdout}`).toBe(0);
      await cp(join(ROOT, "src"), join(archive, "src"), {
        force: true,
        recursive: true,
      });
      await symlink(join(ROOT, "node_modules"), join(archive, "node_modules"));
      try {
        const refused = await runCommand(
          archive,
          [
            process.execPath,
            "run",
            "--silent",
            "bootstrap",
            "--destination",
            destination,
            "--source-packet",
            packet,
            "--json",
          ],
          frontDoorEnv(stateHome, {
            GIT_CEILING_DIRECTORIES: dirname(archive),
          }),
        );
        expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(3);
        const body = envelopeOf(refused.stdout);
        expect(body.result).toMatchObject({
          causeCode: "DOMAIN_BOOTSTRAP_REFUSED",
          outcome: "refused",
          transactionState: "unchanged",
        });
        expect(body.message).toContain(
          "cannot read the template's commit with git",
        );
        expect(body.message).toContain(
          "Repair: rerun from a git clone of the template",
        );
        expect(existsSync(destination)).toBe(false);
        expect(await pendingUnfinished(archive, stateHome)).toEqual([]);
      } finally {
        await rm(join(archive, "node_modules"), { force: true });
      }
    },
    processWatchdog(2),
  );

  test(
    "refuses without leaving a pending case when the destination fills between planning and running",
    async () => {
      const root = temporaryRoot();
      const stateHome = join(root, "state");
      const destination = join(root, "raced-destination");
      const packet = join(root, "packet.md");
      writeFileSync(packet, "# Packet\n");
      const realState = stateAddon({
        root: stateHome,
        report: pendingIdentity,
      });
      const wrappedState: ReturnType<typeof stateAddon> = {
        ...realState,
        transaction: (capability, declaration, work) => {
          mkdirSync(destination, { recursive: true });
          writeFileSync(join(destination, "keep.txt"), "keep\n");
          return realState.transaction(capability, declaration, work);
        },
      };
      const contract = contractFor({
        cli: "bun-typescript-template",
        causes: cliCauses,
        installedAddons: ["state"],
        state: wrappedState.descriptor,
        commands: [
          bootstrapCommand(wrappedState, stateHome),
          pendingCommand(realState, stateHome),
        ],
      });
      const ran = await runInProcess(contract, {
        emergencyRecord: wrappedState.emergencyRecord,
      })([
        "bootstrap",
        "--destination",
        destination,
        "--source-packet",
        packet,
        "--json",
      ]);
      expect(ran.kind).toBe("envelope");
      if (ran.kind === "envelope") {
        expect(ran.exitCode, JSON.stringify(ran.envelope)).toBe(3);
        expect(ran.envelope.result).toMatchObject({
          causeCode: "DOMAIN_BOOTSTRAP_REFUSED",
          outcome: "refused",
          transactionState: "unchanged",
        });
        expect(ran.envelope.message).toContain(
          "destination already contains files",
        );
        expect(ran.envelope.message).toContain("Repair:");
      }
      expect(readFileSync(join(destination, "keep.txt"), "utf8")).toBe(
        "keep\n",
      );
      const pending = await runInProcess(contract, {
        emergencyRecord: realState.emergencyRecord,
      })(["pending", "--json"]);
      expect(pending.kind).toBe("envelope");
      if (pending.kind === "envelope")
        expect(pending.envelope.result.data).toMatchObject({ unfinished: [] });
    },
    processWatchdog(1),
  );

  test(
    "carries the caught error message in DOMAIN_BOOTSTRAP_UNCONFIRMED when installing the staged tree fails",
    async () => {
      const root = temporaryRoot();
      const stateHome = join(root, "state");
      const destination = join(root, "install-failed");
      const packet = join(root, "packet.md");
      writeFileSync(packet, "# Packet\n");
      const realState = stateAddon({
        root: stateHome,
        report: pendingIdentity,
      });
      const wrappedState: ReturnType<typeof stateAddon> = {
        ...realState,
        transaction: (capability, declaration, work) =>
          realState.transaction(
            capability,
            declaration,
            (transaction, operation) =>
              work(
                {
                  ...transaction,
                  record: (effect, runEffect, readBack) => {
                    mkdirSync(destination, { recursive: true });
                    writeFileSync(join(destination, "keep.txt"), "keep\n");
                    return transaction.record(effect, runEffect, readBack);
                  },
                },
                operation,
              ),
          ),
      };
      const contract = contractFor({
        cli: "bun-typescript-template",
        causes: cliCauses,
        installedAddons: ["state"],
        state: wrappedState.descriptor,
        commands: [
          bootstrapCommand(wrappedState, stateHome),
          pendingCommand(realState, stateHome),
        ],
      });
      const ran = await runInProcess(contract, {
        emergencyRecord: wrappedState.emergencyRecord,
      })([
        "bootstrap",
        "--destination",
        destination,
        "--source-packet",
        packet,
        "--json",
      ]);
      expect(ran.kind).toBe("envelope");
      if (ran.kind === "envelope") {
        expect(ran.exitCode, JSON.stringify(ran.envelope)).toBe(3);
        expect(ran.envelope.result).toMatchObject({
          causeCode: "DOMAIN_BOOTSTRAP_UNCONFIRMED",
          outcome: "failed",
          transactionState: "unknown",
        });
        expect(ran.envelope.message).toMatch(
          /ENOTEMPTY|EEXIST|directory not empty|file already exists/i,
        );
        expect(ran.envelope.message).toContain("Repair:");
      }
    },
    processWatchdog(1),
  );
});
