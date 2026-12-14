import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { readKernelPin } from "../../../src/pin/pin.ts";
import { bunSupportFloor } from "../../support/bun-pin.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { inherited } from "../../support/git-fixture.ts";
import { readRealToolchainPin } from "../../support/mise-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const repository = join(import.meta.dir, "../../..");
const pin = readKernelPin(repository);
const repoPin = readRealToolchainPin();
const folder = ownedFolders();

type DoctorCheckResult = {
  readonly status: string;
  readonly check: string;
  readonly detail: string;
};

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function writeStubToolchain(
  root: string,
  options: { readonly kernelTag?: string; readonly omitKernel?: boolean },
): void {
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  const files: readonly [string, string][] = [
    [
      "node_modules/typescript-eslint/package.json",
      '{"name":"typescript-eslint","main":"index.js"}',
    ],
    ["node_modules/typescript-eslint/index.js", "module.exports = {};"],
    [
      "node_modules/typescript/package.json",
      '{"name":"typescript","version":"6.0.2","main":"index.js"}',
    ],
    [
      "node_modules/typescript/index.js",
      'module.exports = { version: "6.0.2" };',
    ],
    ["node_modules/@typescript/native/package.json", '{"version":"7.1.1-rc"}'],
    [
      "node_modules/fallow-type-aware/package.json",
      '{"name":"fallow-type-aware","version":"3.43.2"}',
    ],
    [
      "node_modules/fallow-type-aware/node_modules/typescript/package.json",
      '{"version":"7.0.2"}',
    ],
  ];
  for (const [path, content] of files) write(root, path, content);
  write(root, "node_modules/.bin/tsc", "#!/bin/sh\necho 'Version 7.1.1-rc'\n");
  chmodSync(join(root, "node_modules/.bin/tsc"), 0o755);
  write(
    root,
    "node_modules/.bin/fallow",
    '#!/bin/sh\necho \'{"status":"pass","checks":[]}\'\n',
  );
  chmodSync(join(root, "node_modules/.bin/fallow"), 0o755);
  if (options.omitKernel !== true && options.kernelTag !== undefined) {
    const kernelDir = join(root, "node_modules/agent-cli-kernel");
    mkdirSync(kernelDir, { recursive: true });
    for (const entry of readdirSync(
      join(repository, "node_modules/agent-cli-kernel"),
    )) {
      if (entry === ".bun-tag") continue;
      symlinkSync(
        join(repository, "node_modules/agent-cli-kernel", entry),
        join(kernelDir, entry),
      );
    }
    write(root, "node_modules/agent-cli-kernel/.bun-tag", options.kernelTag);
    symlinkSync(
      join(repository, "node_modules/@logtape"),
      join(root, "node_modules/@logtape"),
    );
    symlinkSync(
      join(repository, "node_modules/@changesets"),
      join(root, "node_modules/@changesets"),
    );
  }
}

function copyCliCheckout(
  options: {
    readonly bunVersion?: string;
    readonly pinMiseToml?: boolean;
    readonly linkNodeModules?: boolean;
    readonly kernelTag?: string;
    readonly omitKernel?: boolean;
  } = {},
): string {
  const root = folder("doctor-cli-");
  ["src", "scripts", "tests/support/test-run-report.ts"].forEach((path) =>
    cpSync(join(repository, path), join(root, path), { recursive: true }),
  );
  copyFileSync(
    join(repository, "kernel-pin.json"),
    join(root, "kernel-pin.json"),
  );
  if (options.bunVersion !== undefined && options.pinMiseToml === true)
    write(
      root,
      "mise.toml",
      `min_version = "2026.11.13"\n\n[tools]\nbun = "${options.bunVersion}"\n`,
    );
  else copyFileSync(join(repository, "mise.toml"), join(root, "mise.toml"));
  copyFileSync(join(repository, "mise.lock"), join(root, "mise.lock"));
  const manifest = {
    name: "bun-typescript-template",
    private: true,
    ...bunSupportFloor(options.bunVersion ?? repoPin),
    dependencies: {
      "agent-cli-kernel": `github:nathanvale/agent-cli-kernel#${pin.commit}`,
    },
  };
  write(root, "package.json", JSON.stringify(manifest, null, 2));
  if (options.linkNodeModules === true)
    symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  else if (options.kernelTag !== undefined || options.omitKernel === true)
    writeStubToolchain(root, options);
  return root;
}

async function runCli(
  root: string,
  args: readonly string[],
  stateHome: string,
) {
  const result = await spawnBounded(
    [process.execPath, join(root, "src/cli.ts"), ...args],
    {
      cwd: root,
      env: {
        ...inherited(),
        BUN_CONFIG_REGISTRY: "http://127.0.0.1:9",
        XDG_STATE_HOME: stateHome,
      },
    },
  );
  return {
    exitCode: result.exit,
    stdout: result.stdout,
    stderr: result.stderr,
    lines: result.stdout.split("\n"),
  };
}

function diagnosticsRecords(stateHome: string): unknown[] {
  const dir = join(
    stateHome,
    "my-agent-dojo",
    "bun-typescript-template",
    "diagnostics",
  );
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
  return files.flatMap((name) =>
    readFileSync(join(dir, name), "utf8")
      .trim()
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as unknown),
  );
}

describe("cli front door and doctor route", () => {
  test(
    "doctor on this checkout exits 0 and --json emits one kernel envelope with results and diagnostics",
    async () => {
      const stateHome = folder("doctor-state-");
      const result = await runCli(repository, ["doctor", "--json"], stateHome);

      expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(0);
      expect(result.stderr).toBe("");
      const envelope = JSON.parse(result.stdout) as {
        readonly result: {
          readonly commandIdentity: string;
          readonly causeCode: string;
          readonly outcome: string;
          readonly effectClass: string;
          readonly exitCode: number;
          readonly data: {
            readonly ready: boolean;
            readonly results: readonly DoctorCheckResult[];
          };
        };
        readonly diagnostics?: {
          readonly status: string;
          readonly file: string | null;
        };
      };
      expect(envelope.result.commandIdentity).toBe(
        "bun-typescript-template.doctor",
      );
      expect(envelope.result.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(envelope.result.outcome).toBe("success");
      expect(envelope.result.effectClass).toBe("inspect");
      expect(envelope.result.exitCode, result.stderr).toBe(0);
      expect(envelope.result.data.ready).toBe(true);
      const checks = envelope.result.data.results.map((f) => f.check);
      expect(checks.slice(0, 8)).toEqual([
        "bun",
        "mise",
        "toolchain",
        "fallow",
        "cache",
        "load",
        "push",
        "audit",
      ]);
      expect(checks).toContain("agent-env");
      expect(checks).toContain("telemetry");
      expect(envelope.diagnostics?.status).toBe("available");
      expect(diagnosticsRecords(stateHome)).toHaveLength(1);
    },
    processWatchdog(1),
  );

  test(
    "doctor without --json prints one line per result on this checkout",
    async () => {
      const stateHome = folder("doctor-state-");
      const result = await runCli(repository, ["doctor"], stateHome);

      expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain(
        Bun.version === repoPin
          ? `ok bun: Bun ${repoPin} matches the toolchain pin (${repoPin}, Support floor >=${repoPin} <${String(Number(repoPin.split(".")[0]) + 1)}.0.0).`
          : `WARN bun: D5: found Bun ${Bun.version}, above mise.toml bun pin ${repoPin}`,
      );
      expect(result.stdout).toContain(
        "ok toolchain: node_modules resolves the accepted lint, compiler and semantic backends.",
      );
      expect(result.stdout).toContain("ok fallow: fallow doctor passes.");
      expect(diagnosticsRecords(stateHome)).toHaveLength(1);
    },
    processWatchdog(1),
  );

  test(
    "doctor without --json writes nothing to stdout on failure and reports failed checks on stderr",
    async () => {
      const root = copyCliCheckout({
        bunVersion: "99.0.0",
        linkNodeModules: true,
      });
      const stateHome = folder("doctor-state-");
      const result = await runCli(root, ["doctor"], stateHome);

      expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
      expect(result.stdout).toMatch(/^(?:Diagnostics: [^\n]+\.jsonl\n)?$/);
      expect(result.stderr).toContain("[DOMAIN_DOCTOR_CHECK_FAILED]");
      expect(result.stderr).toContain(
        "FAIL bun: D6: package.json devEngines.packageManager.version (>=99.0.0 <100.0.0) is above the mise.toml bun pin (",
      );
      expect(result.stderr).toContain("Done when bun run doctor passes.");
    },
    processWatchdog(1),
  );

  test(
    "doctor refuses a checkout that fails a check with DOMAIN_DOCTOR_CHECK_FAILED, results in the envelope, and a diagnostics event",
    async () => {
      const root = copyCliCheckout({
        bunVersion: "99.0.0",
        pinMiseToml: true,
        linkNodeModules: true,
      });
      const stateHome = folder("doctor-state-");
      const result = await runCli(root, ["doctor", "--json"], stateHome);

      expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
      expect(result.stderr).toBe("");
      const envelope = JSON.parse(result.stdout) as {
        readonly result: {
          readonly commandIdentity: string;
          readonly causeCode: string;
          readonly outcome: string;
          readonly exitCode: number;
          readonly data: {
            readonly ready: boolean;
            readonly results: readonly DoctorCheckResult[];
          };
        };
      };
      expect(envelope.result.commandIdentity).toBe(
        "bun-typescript-template.doctor",
      );
      expect(envelope.result.causeCode).toBe("DOMAIN_DOCTOR_CHECK_FAILED");
      expect(envelope.result.outcome).toBe("refused");
      expect(envelope.result.exitCode, result.stderr).toBe(3);
      expect(envelope.result.data.ready).toBe(false);
      const bunFinding = envelope.result.data.results.find(
        (result) => result.check === "bun",
      );
      expect(bunFinding?.status).toBe("FAIL");
      expect(bunFinding?.detail).toContain("mise exec bun@99.0.0");
      expect(diagnosticsRecords(stateHome)).toHaveLength(1);
    },
    processWatchdog(1),
  );

  test(
    "--discover-all lists doctor with its identity and effect class, and doctor --help answers",
    async () => {
      const stateHome = folder("doctor-state-");
      const discover = await runCli(
        repository,
        ["--discover-all", "--json"],
        stateHome,
      );
      expect(discover.exitCode, `${discover.stderr}${discover.stdout}`).toBe(0);
      expect(discover.stderr).toBe("");
      const envelope = JSON.parse(discover.stdout) as {
        readonly result: {
          readonly data: {
            readonly commands: readonly {
              readonly command: {
                readonly commandIdentity: string;
                readonly effectClass: string;
                readonly route: readonly string[];
              };
            }[];
          };
        };
      };
      const listed = envelope.result.data.commands.find(
        (entry) =>
          entry.command.commandIdentity === "bun-typescript-template.doctor",
      );
      expect(listed?.command).toMatchObject({
        commandIdentity: "bun-typescript-template.doctor",
        effectClass: "inspect",
        route: ["doctor"],
      });

      const help = await runCli(repository, ["doctor", "--help"], stateHome);
      expect(help.exitCode, `${help.stderr}${help.stdout}`).toBe(0);
      expect(help.stderr).toBe("");
      expect(help.stdout).toContain("bun-typescript-template.doctor");
    },
    processWatchdog(1),
  );

  test(
    "missing install without node_modules prints one stderr line naming bun install --frozen-lockfile and exits non-zero",
    async () => {
      const root = copyCliCheckout({ linkNodeModules: false });
      const stateHome = folder("doctor-state-");
      const result = await runCli(root, ["doctor"], stateHome);

      expect(result.exitCode, `${result.stderr}${result.stdout}`).not.toBe(0);
      expect(result.stdout).toBe("");
      const stderrLines = result.stderr.trimEnd().split("\n");
      expect(stderrLines).toHaveLength(1);
      expect(stderrLines[0]).toContain("bun install --frozen-lockfile");
    },
    processWatchdog(1),
  );

  test(
    "toolchain result fails when node_modules/agent-cli-kernel is not at the Pin commit",
    async () => {
      const root = copyCliCheckout({
        kernelTag: "nathanvale-agent-cli-kernel-0000000",
      });
      const stateHome = folder("doctor-state-");
      const result = await runCli(root, ["doctor", "--json"], stateHome);

      expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
      expect(result.stderr).toBe("");
      const envelope = JSON.parse(result.stdout) as {
        readonly result: {
          readonly causeCode: string;
          readonly data: {
            readonly ready: boolean;
            readonly results: readonly DoctorCheckResult[];
          };
        };
      };
      expect(envelope.result.causeCode).toBe("DOMAIN_DOCTOR_CHECK_FAILED");
      const toolchain = envelope.result.data.results.find(
        (result) => result.check === "toolchain",
      );
      expect(toolchain?.status).toBe("FAIL");
      expect(toolchain?.detail).toContain("agent-cli-kernel");
      expect(toolchain?.detail).toContain(
        "Repair: bun install --frozen-lockfile.",
      );
    },
    processWatchdog(1),
  );

  test(
    "import failure inside src/causes.ts surfaces its own error instead of reporting the kernel missing",
    async () => {
      const root = copyCliCheckout({ linkNodeModules: true });
      const causesPath = join(root, "src/shared/causes.ts");
      writeFileSync(
        causesPath,
        `${readFileSync(causesPath, "utf8")}\nthrow new Error("planted failure inside causes");\n`,
      );
      const stateHome = folder("doctor-state-");
      const result = await runCli(root, ["doctor"], stateHome);

      expect(result.exitCode, `${result.stderr}${result.stdout}`).not.toBe(0);
      expect(result.stderr).toContain("planted failure inside causes");
      expect(result.stderr).not.toContain("is missing");
    },
    processWatchdog(1),
  );

  test(
    "missing node_modules/agent-cli-kernel with other node_modules present prints one missing-kernel line and exits 1",
    async () => {
      const root = copyCliCheckout({ omitKernel: true });
      const stateHome = folder("doctor-state-");
      const result = await runCli(root, ["doctor"], stateHome);

      expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(1);
      expect(result.stdout).toBe("");
      const stderrLines = result.stderr.trimEnd().split("\n");
      expect(stderrLines).toHaveLength(1);
      expect(stderrLines[0]).toContain(
        "node_modules/agent-cli-kernel is missing",
      );
      expect(stderrLines[0]).toContain("bun install --frozen-lockfile");
    },
    processWatchdog(1),
  );

  test(
    "toolchain result fails with readKernelPin's repair when kernel-pin.json is missing",
    async () => {
      const root = copyCliCheckout({ linkNodeModules: true });
      rmSync(join(root, "kernel-pin.json"));
      const stateHome = folder("doctor-state-");
      const result = await runCli(root, ["doctor", "--json"], stateHome);

      expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
      expect(result.stderr).toBe("");
      const envelope = JSON.parse(result.stdout) as {
        readonly result: {
          readonly causeCode: string;
          readonly data: {
            readonly ready: boolean;
            readonly results: readonly DoctorCheckResult[];
          };
        };
      };
      expect(envelope.result.causeCode).toBe("DOMAIN_DOCTOR_CHECK_FAILED");
      expect(envelope.result.data.ready).toBe(false);
      const toolchain = envelope.result.data.results.find(
        (entry) => entry.check === "toolchain",
      );
      expect(toolchain?.status).toBe("FAIL");
      expect(toolchain?.detail).toContain("kernel-pin.json: is missing");
      expect(toolchain?.detail).toContain(
        "restore it from the last commit that changed it",
      );
      expect(toolchain?.detail).not.toContain("bun install --frozen-lockfile");
    },
    processWatchdog(1),
  );

  test(
    "toolchain result fails with readKernelPin's repair when kernel-pin.json is corrupt",
    async () => {
      const root = copyCliCheckout({ linkNodeModules: true });
      write(root, "kernel-pin.json", "{not valid json");
      const stateHome = folder("doctor-state-");
      const result = await runCli(root, ["doctor", "--json"], stateHome);

      expect(result.exitCode, `${result.stderr}${result.stdout}`).toBe(3);
      expect(result.stderr).toBe("");
      const envelope = JSON.parse(result.stdout) as {
        readonly result: {
          readonly causeCode: string;
          readonly data: {
            readonly ready: boolean;
            readonly results: readonly DoctorCheckResult[];
          };
        };
      };
      expect(envelope.result.causeCode).toBe("DOMAIN_DOCTOR_CHECK_FAILED");
      expect(envelope.result.data.ready).toBe(false);
      const toolchain = envelope.result.data.results.find(
        (entry) => entry.check === "toolchain",
      );
      expect(toolchain?.status).toBe("FAIL");
      expect(toolchain?.detail).toContain("kernel-pin.json: is not JSON.");
      expect(toolchain?.detail).toContain(
        "restore it from the last commit that changed it",
      );
      expect(toolchain?.detail).not.toContain("bun install --frozen-lockfile");
    },
    processWatchdog(1),
  );
});
