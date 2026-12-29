import { existsSync, readFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { join } from "node:path";
import {
  checkToolchain,
  judgeBunSupportFloor,
  readPackageJsonSupportFloor,
  readToolchain,
} from "../../scripts/check-toolchain.ts";
import {
  compareVersions,
  createMiseAdapter,
  type MiseAdapter,
  type MisePathResult,
} from "../../scripts/mise-adapter.ts";
import { unreadableFileFinding } from "../../scripts/toolchain-diagnostics.ts";
import { readOptionalFile } from "../../scripts/toolchain-files.ts";
import {
  type BunRun,
  dependencyAdvisoryChecks,
  runBun,
} from "../dependency-advisory/dependency-advisory.ts";
import { type AgentCheckOptions, agentChecks } from "./agent.ts";
import { fallowCache } from "./fallow-cache.ts";
import { mainBranchCheck } from "./main-branch.ts";
import { type GitRead, gitTimeoutMilliseconds, pushCheck } from "./push.ts";
import {
  repositorySettingsDriftChecks,
  type SettingsDriftOptions,
} from "../repository-settings/repository-settings.ts";
import { type KernelPin, kernelPinFile, readKernelPin } from "../pin/pin.ts";
import { runGitCommand } from "../template-upgrade/git.ts";
import { resolveToolchain } from "../toolchain/toolchain.ts";

export type CheckResult = {
  readonly status: "ok" | "FAIL" | "WARN";
  readonly check: string;
  readonly detail: string;
};

export type DoctorReport = {
  readonly ready: boolean;
  readonly results: readonly CheckResult[];
};

const install = "bun install --frozen-lockfile";
const installedKernelFolder = "node_modules/agent-cli-kernel";

function resolveMiseBun(
  root: string,
  environment: Readonly<Record<string, string | undefined>>,
  minVersion: string,
  mise: MiseAdapter,
): MisePathResult | undefined {
  const version = mise.version({ cwd: root, env: environment });
  if (version.kind !== "ok" || compareVersions(version.version, minVersion) < 0)
    return undefined;
  return mise.whichBun({ cwd: root, env: environment });
}

function readDoctorMiseConfig(
  root: string,
):
  | { readonly kind: "ok"; readonly config: ReturnType<typeof readToolchain> }
  | { readonly kind: "unreadable"; readonly result: CheckResult } {
  const miseTomlRead = readOptionalFile(join(root, "mise.toml"));
  if (miseTomlRead.kind === "unreadable") {
    const finding = unreadableFileFinding(
      "D23",
      "mise.toml",
      miseTomlRead.reason,
    );
    return {
      kind: "unreadable",
      result: {
        status: finding.severity,
        check: finding.check,
        detail: finding.detail,
      },
    };
  }
  const localMiseRead = readOptionalFile(join(root, ".config/mise.toml"));
  if (localMiseRead.kind === "unreadable") {
    const finding = unreadableFileFinding(
      "D23",
      ".config/mise.toml",
      localMiseRead.reason,
    );
    return {
      kind: "unreadable",
      result: {
        status: finding.severity,
        check: finding.check,
        detail: finding.detail,
      },
    };
  }
  return {
    kind: "ok",
    config: readToolchain({
      miseToml: miseTomlRead.kind === "ok" ? miseTomlRead.content : null,
      localMiseToml: localMiseRead.kind === "ok" ? localMiseRead.content : null,
    }),
  };
}

function bunVersion(
  root: string,
  environment: Readonly<Record<string, string | undefined>>,
  options: {
    readonly mise?: MiseAdapter | undefined;
    readonly activeBunVersion: string;
    readonly activeBunPath: string;
  },
): readonly CheckResult[] {
  const floorResult = readPackageJsonSupportFloor(
    readOptionalFile(join(root, "package.json")),
  );
  const loaded = readDoctorMiseConfig(root);
  if (loaded.kind === "unreadable") return [loaded.result];
  const { config } = loaded;
  const pin = config.ok ? config.pin : undefined;
  const miseBun = config.ok
    ? resolveMiseBun(
        root,
        environment,
        config.minVersion,
        options.mise ?? createMiseAdapter(),
      )
    : undefined;
  const findings = judgeBunSupportFloor({
    floorResult,
    pin,
    activeVersion: options.activeBunVersion,
    activePath: options.activeBunPath,
    miseBun,
    untrustedSeverity: "WARN",
  });
  if (findings.length === 0 && floorResult.ok)
    return [
      {
        status: "ok",
        check: "bun",
        detail:
          pin !== undefined
            ? `Bun ${options.activeBunVersion} matches the toolchain pin (${pin}, Support floor ${floorResult.supportFloor}).`
            : `Bun ${options.activeBunVersion} meets Support floor ${floorResult.supportFloor}.`,
      },
    ];
  return findings.map(({ severity, check, detail }) => ({
    status: severity,
    check,
    detail,
  }));
}

function installedKernelProblem(root: string): string | undefined {
  let pin: KernelPin;
  try {
    pin = readKernelPin(root);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  const kernelDirectory = join(root, installedKernelFolder);
  if (!existsSync(kernelDirectory))
    return `${installedKernelFolder} is missing. Repair: ${install}.`;
  const tagFile = join(kernelDirectory, ".bun-tag");
  const tag = existsSync(tagFile)
    ? readFileSync(tagFile, "utf8").trim()
    : undefined;
  const installedCommit = /([0-9a-f]{7,40})$/.exec(tag ?? "")?.[1];
  if (installedCommit === undefined || !pin.commit.startsWith(installedCommit))
    return `${installedKernelFolder} is at ${tag ?? "no tag"}, and ${kernelPinFile} pins ${pin.commit}. Repair: ${install}.`;
  return undefined;
}

function toolchain(root: string): CheckResult {
  if (!existsSync(join(root, "node_modules")))
    return {
      status: "FAIL",
      check: "toolchain",
      detail: `node_modules is missing. Repair: ${install}.`,
    };
  try {
    resolveToolchain(root);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const reason = message.split("\n")[0]?.replace(/\.?$/, ".");
    return {
      status: "FAIL",
      check: "toolchain",
      detail: `${reason} Repair: ${install}.`,
    };
  }
  const kernelProblem = installedKernelProblem(root);
  if (kernelProblem !== undefined)
    return {
      status: "FAIL",
      check: "toolchain",
      detail: kernelProblem,
    };
  return {
    status: "ok",
    check: "toolchain",
    detail:
      "node_modules resolves the accepted lint, compiler and semantic backends.",
  };
}

type FallowCheck = {
  id: string;
  status: string;
  message: string;
  repair: string | undefined;
};

type FallowReport = { status: string; checks: FallowCheck[] };

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function fallowCheck(value: unknown): FallowCheck | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const id = text(Reflect.get(value, "id"));
  const status = text(Reflect.get(value, "status"));
  const message = text(Reflect.get(value, "message"));
  if (id === undefined || status === undefined || message === undefined)
    return undefined;
  const remediation: unknown = Reflect.get(value, "remediation");
  const repair =
    typeof remediation === "object" && remediation !== null
      ? text(Reflect.get(remediation, "command"))
      : undefined;
  return { id, status, message, repair };
}

function fallowReport(output: string): FallowReport | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null) return undefined;
  const status = text(Reflect.get(parsed, "status"));
  const listed: unknown = Reflect.get(parsed, "checks");
  if (status === undefined || !Array.isArray(listed)) return undefined;
  const checks = listed.map(fallowCheck);
  if (checks.some((check) => check === undefined)) return undefined;
  return { status, checks: checks.filter((check) => check !== undefined) };
}

function fallowReadiness(root: string): CheckResult {
  const fallow = join(root, "node_modules/.bin/fallow");
  if (!existsSync(fallow))
    return {
      status: "FAIL",
      check: "fallow",
      detail: `node_modules/.bin/fallow is missing. Repair: ${install}.`,
    };
  const result = Bun.spawnSync(
    [fallow, "doctor", "--format", "json", "--quiet"],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  const report = fallowReport(result.stdout.toString());
  if (report === undefined)
    return {
      status: "FAIL",
      check: "fallow",
      detail: `fallow doctor exited ${result.exitCode} without a readiness report. Repair: ${install}, then run node_modules/.bin/fallow doctor to read its error.`,
    };
  if (report.status === "pass")
    return {
      status: "ok",
      check: "fallow",
      detail: "fallow doctor passes.",
    };
  const flagged =
    report.checks.find((check) => check.status === "fail") ??
    report.checks.find((check) => check.status === "warn");
  const message = flagged
    ? `${flagged.id}: ${flagged.message.replace(/\.?$/, ".")}`
    : `fallow doctor reported ${report.status}.`;
  const repair = flagged?.repair
    ? ` Repair: run ${flagged.repair} from the repository root.`
    : " Repair: run node_modules/.bin/fallow doctor for the details.";
  return {
    status: report.status === "fail" ? "FAIL" : "WARN",
    check: "fallow",
    detail: `${message}${repair}`,
  };
}

function hostLoad(): CheckResult {
  const load = loadavg()[0] ?? 0;
  const cores = availableParallelism();
  const summary = `one-minute load ${load.toFixed(1)} on ${cores} cores`;
  if (load > cores)
    return {
      status: "WARN",
      check: "load",
      detail: `${summary}. Repair: run the full suite and timing-sensitive cases where AGENTS.md (Checks) says.`,
    };
  return { status: "ok", check: "load", detail: `${summary}.` };
}

function gitRead(root: string, args: readonly string[]): GitRead {
  try {
    return {
      launched: true,
      result: runGitCommand(root, args, {
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
          LC_ALL: "C",
        },
        timeoutMilliseconds: gitTimeoutMilliseconds,
      }),
    };
  } catch (error) {
    return {
      launched: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function stopAfterHang(
  read: (root: string, args: readonly string[]) => GitRead,
): (root: string, args: readonly string[]) => GitRead {
  let hung = false;
  return (root, args) => {
    if (hung)
      return {
        launched: true,
        result: {
          exitCode: 1,
          stdout: new Uint8Array(),
          stderr: new Uint8Array(),
          timedOut: true,
        },
      };
    const answer = read(root, args);
    hung = answer.launched && answer.result.timedOut;
    return answer;
  };
}

async function dependencyAdvisoryCheck(
  root: string,
  bun: BunRun,
): Promise<readonly CheckResult[]> {
  const { findings } = await dependencyAdvisoryChecks(bun, root);
  if (findings.length === 0)
    return [
      {
        status: "ok",
        check: "dependency-advisory",
        detail: "bun audit reports no high or critical advisory.",
      },
    ];
  return findings.map((finding) => ({
    status: "WARN",
    check: finding.kind === "advisory" ? "dependency-advisory" : "audit",
    detail: finding.message,
  }));
}

const lintTimingRoute =
  "Lint is slow? Run TIMING=1 bunx eslint . (or --stats -f json) and time rules one at a time: the first type-aware rule always looks slowest.";

async function miseChecks(
  root: string,
  environment: Readonly<Record<string, string | undefined>>,
  mise?: MiseAdapter,
): Promise<readonly CheckResult[]> {
  const findings = await checkToolchain({
    root,
    env: environment,
    mise,
    includeWorkflows: false,
    includeSupportFloor: false,
    includeVersionDrift: false,
    untrustedSeverity: "WARN",
  });
  if (findings.length === 0)
    return [
      {
        status: "ok",
        check: "mise",
        detail: "mise.toml and mise.lock match.",
      },
    ];
  return findings.map((finding) => ({
    status: finding.severity,
    check: finding.check,
    detail: finding.detail,
  }));
}

export async function doctor(
  root: string,
  bun: BunRun = runBun(root),
  agent: AgentCheckOptions = { environment: process.env },
  options: SettingsDriftOptions & {
    readonly slowLint?: boolean | undefined;
    readonly mise?: MiseAdapter | undefined;
    readonly activeBunVersion?: string | undefined;
    readonly activeBunPath?: string | undefined;
  } = {},
): Promise<DoctorReport> {
  const installed = toolchain(root);
  const answeredGitRead = stopAfterHang(gitRead);
  const results = [
    ...bunVersion(root, agent.environment, {
      mise: options.mise,
      activeBunVersion: options.activeBunVersion ?? Bun.version,
      activeBunPath: options.activeBunPath ?? process.execPath,
    }),
    ...(await miseChecks(root, agent.environment, options.mise)),
    installed,
    ...(installed.status === "ok" ? [fallowReadiness(root)] : []),
    fallowCache(root),
    hostLoad(),
    pushCheck(root, answeredGitRead),
    mainBranchCheck(root, answeredGitRead),
    ...(await dependencyAdvisoryCheck(root, bun)),
    ...agentChecks(agent),
    ...(options.slowLint === true
      ? [{ status: "ok" as const, check: "slow-lint", detail: lintTimingRoute }]
      : []),
    ...(await repositorySettingsDriftChecks(root, options)),
  ];
  return {
    ready: results.every((result) => result.status !== "FAIL"),
    results,
  };
}

export function formatDoctorReport(report: DoctorReport): string {
  const lineOf = ({ status, check, detail }: CheckResult) =>
    `${status} ${check}: ${detail}\n`;
  if (report.ready) return report.results.map(lineOf).join("");
  const failed = report.results.filter(({ status }) => status === "FAIL");
  const others = report.results.filter(({ status }) => status !== "FAIL");
  return [
    ...failed.map(lineOf),
    "Done when bun run doctor passes.\n",
    ...others.map(lineOf),
  ].join("");
}
