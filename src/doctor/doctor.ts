import { existsSync, readFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { join } from "node:path";
import { checkToolchain } from "../../scripts/check-toolchain.ts";
import type { MiseAdapter } from "../../scripts/mise-adapter.ts";
import {
  type BunRun,
  dependencyAdvisoryChecks,
  runBun,
} from "../dependency-advisory/dependency-advisory.ts";
import { type AgentCheckOptions, agentChecks } from "./agent.ts";
import { fallowCache } from "./fallow-cache.ts";
import {
  repositorySettingsDriftChecks,
  type SettingsDriftOptions,
} from "../repository-settings/repository-settings.ts";
import { type KernelPin, kernelPinFile, readKernelPin } from "../pin/pin.ts";
import { decodeUtf8Strict } from "../shared/cli-error.ts";
import {
  type GitCommandResult,
  withoutGitLocation,
} from "../shared/git-environment.ts";
import { readBunPin, resolveToolchain } from "../toolchain/toolchain.ts";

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

async function pinnedBun(root: string): Promise<string | undefined> {
  try {
    return readBunPin(await Bun.file(join(root, "package.json")).json());
  } catch {
    return undefined;
  }
}

async function bunVersion(root: string): Promise<CheckResult> {
  const pinned = await pinnedBun(root);
  if (pinned === undefined)
    return {
      status: "FAIL",
      check: "bun",
      detail:
        'package.json has no toolchain pin. Repair: add "devEngines": { "packageManager": { "name": "bun", "version": "<version>", "onFail": "error" } } to package.json.',
    };
  if (pinned === Bun.version)
    return {
      status: "ok",
      check: "bun",
      detail: `Bun ${Bun.version} matches the toolchain pin.`,
    };
  return {
    status: "FAIL",
    check: "bun",
    detail: `found Bun ${Bun.version}, pinned ${pinned}. Repair: run each command as mise exec bun@${pinned} -- <command>. If mise reports bun@${pinned} missing, run mise install --locked first. In a hosted check, pin bun = "${pinned}" in mise.toml so mise install --locked installs it.`,
  };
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

export type FallowCheck = {
  id: string;
  status: string;
  message: string;
  repair: string | undefined;
};

export type FallowReport = { status: string; checks: FallowCheck[] };

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function fallowCheck(value: unknown): FallowCheck | undefined {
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

export function fallowReport(output: string): FallowReport | undefined {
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

function runSync(
  command: string[],
  options: {
    readonly cwd?: string;
    readonly env?: Record<string, string | undefined>;
    readonly timeout?: number;
    readonly killSignal?: "SIGKILL";
  },
) {
  return Bun.spawnSync(command, {
    ...options,
    stdout: "pipe",
    stderr: "pipe",
  });
}

export function fallowReadiness(root: string): CheckResult {
  const fallow = join(root, "node_modules/.bin/fallow");
  if (!existsSync(fallow))
    return {
      status: "FAIL",
      check: "fallow",
      detail: `node_modules/.bin/fallow is missing. Repair: ${install}.`,
    };
  const result = runSync([fallow, "doctor", "--format", "json", "--quiet"], {
    cwd: root,
  });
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

const gitTimeoutMilliseconds = 4_000;
const scpSshPattern = /^(?:[^/@:]+@)?([^/@:]+):(.+)$/;
const urlSchemePattern = /^([a-z][a-z0-9+.-]*):\/\//i;

function sshTarget(url: string): { host: string; path: string } | undefined {
  const schemeMatch = urlSchemePattern.exec(url);
  if (schemeMatch !== null) {
    const scheme = schemeMatch[1]?.toLowerCase();
    if (scheme !== "ssh" && scheme !== "git+ssh") return undefined;
    try {
      const parsed = new URL(url);
      if (parsed.hostname === "") return undefined;
      return {
        host: parsed.hostname,
        path: parsed.pathname.replace(/^\/+/, ""),
      };
    } catch {
      return undefined;
    }
  }
  const scpMatch = scpSshPattern.exec(url);
  if (scpMatch === null) return undefined;
  const [, host, rawPath] = scpMatch;
  if (host === undefined || rawPath === undefined) return undefined;
  return { host, path: rawPath.replace(/^\/+/, "") };
}

function transportLabel(url: string): string {
  const scheme = urlSchemePattern.exec(url)?.[1]?.toLowerCase();
  if (scheme === "https") return "HTTPS";
  if (scheme === "http") return "HTTP";
  if (scheme !== undefined) return scheme;
  return "a local path";
}

type GitRead =
  | { readonly launched: false; readonly reason: string }
  | { readonly launched: true; readonly result: GitCommandResult };

function firstLine(value: string): string {
  return value.trim().split("\n")[0]?.trim() ?? "";
}

function gitRead(root: string, args: readonly string[]): GitRead {
  try {
    const child = runSync(["git", "-C", root, ...args], {
      env: withoutGitLocation({
        ...process.env,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        LC_ALL: "C",
      }),
      timeout: gitTimeoutMilliseconds,
      killSignal: "SIGKILL",
    });
    return {
      launched: true,
      result: {
        exitCode: child.exitCode,
        stdout: new Uint8Array(child.stdout),
        stderr: new Uint8Array(child.stderr),
        timedOut: child.exitedDueToTimeout === true,
      },
    };
  } catch (error) {
    return {
      launched: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function isAbsentOrigin(exitCode: number, stderr: string): boolean {
  return (
    (exitCode === 2 && stderr.includes("No such remote 'origin'")) ||
    (exitCode === 128 && stderr.includes("fatal: not a git repository"))
  );
}

function pushGitFailure(
  exitCode: number,
  stderrBytes: Uint8Array,
): CheckResult {
  const stderr = new TextDecoder("utf-8").decode(stderrBytes).trim();
  if (isAbsentOrigin(exitCode, stderr))
    return {
      status: "ok",
      check: "push",
      detail: "no origin push URL to check.",
    };
  const reason = firstLine(stderr);
  const problem =
    reason === ""
      ? `git remote get-url --push origin exited ${String(exitCode)}.`
      : `git remote get-url --push origin exited ${String(exitCode)} (${reason}).`;
  return {
    status: "WARN",
    check: "push",
    detail: `${problem} Repair: run git remote get-url --push origin in the repository root to see why.`,
  };
}

function decodePushUrl(
  stdoutBytes: Uint8Array,
):
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly result: CheckResult } {
  try {
    return {
      ok: true,
      url: decodeUtf8Strict(stdoutBytes, "origin push URL").trim(),
    };
  } catch (error) {
    const reason = firstLine(
      error instanceof Error ? error.message : String(error),
    );
    return {
      ok: false,
      result: {
        status: "WARN",
        check: "push",
        detail: `origin push URL could not be decoded (${reason}). Repair: check the origin push URL in .git/config.`,
      },
    };
  }
}

function pushTransport(root: string): CheckResult {
  const read = gitRead(root, ["remote", "get-url", "--push", "origin"]);
  if (!read.launched)
    return {
      status: "WARN",
      check: "push",
      detail: `git could not start (${firstLine(read.reason)}). Repair: install git or add it to PATH.`,
    };
  const { result } = read;
  if (result.timedOut)
    return {
      status: "WARN",
      check: "push",
      detail: `git remote get-url --push origin timed out after ${gitTimeoutMilliseconds} ms. Repair: run git remote get-url --push origin in the repository root to see why it hung.`,
    };
  if (result.exitCode !== 0)
    return pushGitFailure(result.exitCode, result.stderr);
  const decoded = decodePushUrl(result.stdout);
  if (!decoded.ok) return decoded.result;
  const { url } = decoded;
  if (url === "")
    return {
      status: "ok",
      check: "push",
      detail: "no origin push URL to check.",
    };
  const ssh = sshTarget(url);
  if (ssh !== undefined)
    return {
      status: "WARN",
      check: "push",
      detail: `origin pushes over SSH, which can drop while the pre-push fault replay runs. Repair: git remote set-url --push origin https://${ssh.host}/${ssh.path}`,
    };
  return {
    status: "ok",
    check: "push",
    detail: `origin pushes over ${transportLabel(url)}.`,
  };
}

export async function dependencyAdvisoryCheck(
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

export const lintTimingRoute =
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
  } = {},
): Promise<DoctorReport> {
  const installed = toolchain(root);
  const results = [
    await bunVersion(root),
    ...(await miseChecks(root, agent.environment, options.mise)),
    installed,
    ...(installed.status === "ok" ? [fallowReadiness(root)] : []),
    fallowCache(root),
    hostLoad(),
    pushTransport(root),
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
  const lines = report.results.map(
    ({ status, check, detail }) => `${status} ${check}: ${detail}\n`,
  );
  if (!report.ready) lines.push("Done when bun run doctor passes.\n");
  return lines.join("");
}
