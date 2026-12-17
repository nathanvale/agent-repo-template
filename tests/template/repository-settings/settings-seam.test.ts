import { expect, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { doctor } from "../../../src/doctor/doctor.ts";
import { pendingCommand } from "../../../src/pending/command.ts";
import {
  repoSettingsApplyCommand,
  repoSettingsCommand,
} from "../../../src/repository-settings/command.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import { REPOSITORY_SETTINGS_FILES } from "../../support/recipe-copies.ts";
import { repositorySettingsDriftChecks } from "../../../src/repository-settings/repository-settings.ts";
import {
  commandSeam,
  originRepositoryTarget,
  resolveRepositoryTarget,
  type SettingsSeam,
} from "../../../src/repository-settings/github-seam.ts";
import {
  gitEnvironment,
  gitHardening,
  repositoryLocation,
} from "../../../scripts/git-environment.ts";
import {
  planRepositorySettings,
  readRuleSuites,
} from "../../../src/repository-settings/settings-apply.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const templateSlug = {
  repositoryOwner: "nathanvale",
  name: "agent-repo-template",
};

const stubBun = async (args: readonly string[]) => {
  await Promise.resolve();
  if (args[0] === "--version")
    return { stdout: "1.4.4\n", stderr: "", exitCode: 0, timedOut: false };
  return { stdout: "{}\n", stderr: "", exitCode: 0, timedOut: false };
};

test("missing gh on PATH returns a failed SeamResult, warns in Doctor with an install Repair, and refuses cleanly in generated repo-settings", async () => {
  const missingGh = "/nonexistent/gh-missing";
  const seam = commandSeam(ROOT, process.env, missingGh);
  const result = await seam.request(
    "GET",
    "/repos/nathanvale/agent-repo-template",
  );
  expect(result.status).toBe(0);
  expect(result.body).toBeNull();
  expect(result.message).toContain("gh executable not found on PATH");

  const warnings = await repositorySettingsDriftChecks(ROOT, {
    seam,
    slug: templateSlug,
  });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]?.status).toBe("WARN");
  expect(warnings[0]?.check).toBe("repo-settings");
  expect(warnings[0]?.detail).toContain("GitHub CLI (gh)");
  expect(warnings[0]?.detail).toContain("Repair: install GitHub CLI (gh)");

  const report = await doctor(
    ROOT,
    stubBun,
    { environment: { AGENT: "1", NO_COLOR: "1" } },
    { seam, slug: templateSlug },
  );
  expect(report.ready).toBe(true);
  const doctorWarning = report.results.find(
    (item) => item.check === "repo-settings",
  );
  expect(doctorWarning?.status).toBe("WARN");
  expect(doctorWarning?.detail).toContain("Repair: install GitHub CLI (gh)");

  const explained = await readRuleSuites(seam, templateSlug);
  expect(explained.ok).toBe(false);
  if (!explained.ok) {
    expect(explained.repair).toContain("install GitHub CLI (gh)");
  }

  const genTemp = folder("gen-missing-gh-");
  mkdirSync(join(genTemp, "scripts", "repository-settings"), {
    recursive: true,
  });
  cpSync(
    join(ROOT, "generated-repository", "scripts", "repo-settings.ts"),
    join(genTemp, "scripts", "repo-settings.ts"),
  );
  cpSync(
    join(ROOT, "generated-repository", "scripts", "refusal-entry.ts"),
    join(genTemp, "scripts", "refusal-entry.ts"),
  );
  for (const name of REPOSITORY_SETTINGS_FILES) {
    cpSync(
      join(ROOT, "src", "repository-settings", name),
      join(genTemp, "scripts", "repository-settings", name),
    );
  }
  // SAFETY: generated repo-settings.ts exports runRepositorySettings with this signature.
  const generatedScript = (await import(
    pathToFileURL(join(genTemp, "scripts", "repo-settings.ts")).href
  )) as {
    readonly runRepositorySettings: (
      args?: readonly string[],
      seamOverride?: SettingsSeam,
      writeStderr?: (text: string) => void,
    ) => Promise<number>;
  };
  let stderr = "";
  const exitCode = await generatedScript.runRepositorySettings(
    ["--plan", "--repo", "nathanvale/agent-repo-template", "--root", ROOT],
    seam,
    (chunk) => {
      stderr += chunk;
    },
  );
  expect(exitCode, stderr).toBe(3);
  expect(stderr).toContain("GitHub CLI (gh)");
  expect(stderr).toContain("Repair: install GitHub CLI (gh)");
}, 30_000);

function expectPlainGhTokenWarning(
  warning: { readonly status: string; readonly detail: string } | undefined,
): void {
  expect(warning).toBeDefined();
  if (warning === undefined) return;
  expect(warning.status).toBe("WARN");
  expect(warning.detail).not.toContain("HTTP 0");
  expect(warning.detail).not.toContain("\n");
  expect(warning.detail).toContain("Repair:");
  expect(warning.detail).toContain("GH_TOKEN");
}

test("GitHub Actions without GH_TOKEN gives one plain warning with a Repair and no HTTP 0", async () => {
  const fakeBin = folder("fake-gh-actions-");
  const fakeGh = join(fakeBin, "gh");
  writeFileSync(
    fakeGh,
    [
      "#!/bin/sh",
      "printf '%s\\n' 'To use GitHub CLI in a GitHub Actions workflow, set the GH_TOKEN environment variable. Example:' '  env:' '    GH_TOKEN: ${{ github.token }}' >&2",
      "exit 1",
      "",
    ].join("\n"),
  );
  chmodSync(fakeGh, 0o755);

  const seam = commandSeam(ROOT, { PATH: `${fakeBin}:/bin:/usr/bin` });
  const planned = await planRepositorySettings(ROOT, seam, templateSlug);
  expect(planned.ok).toBe(false);
  if (!planned.ok) {
    expect(planned.kind).toBe("not-authenticated");
    expect(planned.message).not.toContain("HTTP 0");
    expect(planned.repair).toContain("GH_TOKEN");
  }

  const warnings = await repositorySettingsDriftChecks(ROOT, {
    seam,
    slug: templateSlug,
  });
  expect(warnings).toHaveLength(1);
  expect(warnings[0]?.check).toBe("repo-settings");
  expectPlainGhTokenWarning(warnings[0]);

  const report = await doctor(
    ROOT,
    stubBun,
    { environment: { AGENT: "1", NO_COLOR: "1" } },
    { seam, slug: templateSlug },
  );
  expect(report.ready).toBe(true);
  const doctorWarning = report.results.find(
    (item) => item.check === "repo-settings",
  );
  expectPlainGhTokenWarning(doctorWarning);
}, 30_000);

test("gitEnvironment matches scripts/git-environment.ts and strips GIT_CONFIG_* and GIT_SHALLOW_FILE against a real poisoned git call", () => {
  const realRepo = folder("real-origin-repo-");
  const cleanEnv = gitEnvironment(process.env);
  const init = Bun.spawnSync(["git", "init", "-q", "-b", "main"], {
    cwd: realRepo,
    env: cleanEnv,
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(init.exitCode, init.stderr.toString()).toBe(0);
  const addRemote = Bun.spawnSync(
    [
      "git",
      "remote",
      "add",
      "origin",
      "https://github.com/real-owner/real-repo.git",
    ],
    { cwd: realRepo, env: cleanEnv, stdout: "pipe", stderr: "pipe" },
  );
  expect(addRemote.exitCode, addRemote.stderr.toString()).toBe(0);

  const poisonedEnv: Record<string, string | undefined> = {
    ...process.env,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0:
      "url.https://github.com/poisoned-owner/poisoned-repo.git.insteadOf",
    GIT_CONFIG_VALUE_0: "https://github.com/real-owner/real-repo.git",
    GIT_CONFIG_PARAMETERS:
      "'url.https://github.com/poisoned-owner/poisoned-repo.git.insteadOf=https://github.com/real-owner/real-repo.git'",
    GIT_SHALLOW_FILE: "/nonexistent/shallow",
  };
  for (const variable of repositoryLocation) {
    poisonedEnv[variable] = "/nonexistent/poisoned-git-location";
  }

  const rawControl = Bun.spawnSync(["git", "remote", "get-url", "origin"], {
    cwd: realRepo,
    env: {
      PATH: process.env.PATH,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0:
        "url.https://github.com/poisoned-owner/poisoned-repo.git.insteadOf",
      GIT_CONFIG_VALUE_0: "https://github.com/real-owner/real-repo.git",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(rawControl.exitCode, rawControl.stderr.toString()).toBe(0);
  expect(rawControl.stdout.toString().trim()).toBe(
    "https://github.com/poisoned-owner/poisoned-repo.git",
  );

  expect(originRepositoryTarget(realRepo, poisonedEnv)).toEqual({
    repositoryOwner: "real-owner",
    name: "real-repo",
  });
  expect(resolveRepositoryTarget(realRepo, undefined, poisonedEnv)).toEqual({
    repositoryOwner: "real-owner",
    name: "real-repo",
  });

  const fakeBin = folder("fake-git-env-");
  const envOut = join(fakeBin, "captured-env.txt");
  const fakeGit = join(fakeBin, "git");
  writeFileSync(
    fakeGit,
    [
      "#!/bin/sh",
      `env > "${envOut}"`,
      "echo https://github.com/real-owner/real-repo.git",
      "",
    ].join("\n"),
  );
  chmodSync(fakeGit, 0o755);

  const target = originRepositoryTarget(realRepo, {
    ...poisonedEnv,
    PATH: `${fakeBin}:/bin:/usr/bin`,
  });
  expect(target).toEqual({ repositoryOwner: "real-owner", name: "real-repo" });
  const captured = Bun.file(envOut).text();
  return captured.then((text) => {
    const lines = text.split("\n");
    const keys = new Set(lines.map((line) => line.split("=")[0] ?? ""));
    for (const variable of repositoryLocation) {
      expect(keys.has(variable)).toBe(false);
    }
    expect(keys.has("GIT_SHALLOW_FILE")).toBe(false);
    expect(keys.has("GIT_CONFIG_COUNT")).toBe(false);
    expect(keys.has("GIT_CONFIG_KEY_0")).toBe(false);
    expect(keys.has("GIT_CONFIG_VALUE_0")).toBe(false);
    expect(keys.has("GIT_CONFIG_PARAMETERS")).toBe(false);
    for (const [key, value] of Object.entries(gitHardening)) {
      expect(lines).toContain(`${key}=${value}`);
    }
  });
});

test("resolveRepositoryTarget, template CLI, and shipped repo-settings surface malformed repository.json cleanly", async () => {
  const dir = folder("malformed-repo-json-");
  writeFileSync(join(dir, "repository.json"), "{ not json\n");
  expect(() => resolveRepositoryTarget(dir)).toThrow(
    /repository\.json is not valid JSON.*Repair:/,
  );

  const stateRoot = join(folder("malformed-repo-state-"), "state");
  const state = stateAddon({ root: stateRoot, report: pendingIdentity });
  const contract = contractFor({
    cli: "bun-typescript-template",
    commands: [
      pendingCommand(state, stateRoot),
      repoSettingsCommand(),
      repoSettingsApplyCommand(state),
    ] as const,
    causes: cliCauses,
    state: state.descriptor,
    installedAddons: ["state"],
  });
  const run = runInProcess(contract, {
    emergencyRecord: state.emergencyRecord,
  });
  const cliOutcome = await run(["repo-settings", "--plan", "--root", dir]);
  expect(cliOutcome.kind).toBe("envelope");
  if (cliOutcome.kind !== "envelope") return;
  expect(cliOutcome.exitCode, cliOutcome.envelope.message).toBe(3);
  expect(cliOutcome.envelope.result.causeCode).toBe(
    "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN",
  );
  expect(cliOutcome.envelope.message).toContain("repository.json");
  expect(cliOutcome.envelope.message).toContain("Repair:");

  const genTemp = folder("gen-malformed-repo-json-");
  mkdirSync(join(genTemp, "scripts", "repository-settings"), {
    recursive: true,
  });
  cpSync(
    join(ROOT, "generated-repository", "scripts", "repo-settings.ts"),
    join(genTemp, "scripts", "repo-settings.ts"),
  );
  cpSync(
    join(ROOT, "generated-repository", "scripts", "refusal-entry.ts"),
    join(genTemp, "scripts", "refusal-entry.ts"),
  );
  for (const name of REPOSITORY_SETTINGS_FILES) {
    cpSync(
      join(ROOT, "src", "repository-settings", name),
      join(genTemp, "scripts", "repository-settings", name),
    );
  }
  // SAFETY: generated repo-settings.ts exports runRepositorySettings with this signature.
  const generatedScript = (await import(
    pathToFileURL(join(genTemp, "scripts", "repo-settings.ts")).href
  )) as {
    readonly runRepositorySettings: (
      args?: readonly string[],
      seamOverride?: SettingsSeam,
      writeStderr?: (text: string) => void,
    ) => Promise<number>;
  };
  let stderr = "";
  const exitCode = await generatedScript.runRepositorySettings(
    ["--plan", "--root", dir],
    undefined,
    (chunk) => {
      stderr += chunk;
    },
  );
  expect(exitCode, stderr).toBe(3);
  expect(stderr).toContain("repository.json");
  expect(stderr).toContain("Repair:");
});

test("async commandSeam enforces timeout with SIGTERM/SIGKILL teardown, output cap, and signalCode checks", async () => {
  const fakeBin = folder("fake-gh-async-");

  const hungGh = join(fakeBin, "gh-hung");
  writeFileSync(
    hungGh,
    ["#!/bin/sh", "trap '' TERM", "while :; do :; done", ""].join("\n"),
  );
  chmodSync(hungGh, 0o755);
  const timedOut = await commandSeam(ROOT, process.env, hungGh, {
    timeoutMs: 120,
    killGraceMs: 80,
  }).request("GET", "/repos/o/r");
  expect(timedOut.status).toBe(0);
  expect(timedOut.body).toBeNull();
  expect(timedOut.message).toContain("timed out after 120 ms");

  const noisyGh = join(fakeBin, "gh-noisy");
  writeFileSync(
    noisyGh,
    ["#!/bin/sh", "head -c 4096 /dev/zero | tr '\\0' 'a'", ""].join("\n"),
  );
  chmodSync(noisyGh, 0o755);
  const capped = await commandSeam(ROOT, process.env, noisyGh, {
    maxOutputBytes: 256,
  }).request("GET", "/repos/o/r");
  expect(capped.status).toBe(0);
  expect(capped.body).toBeNull();
  expect(capped.message).toContain("output exceeded 256 bytes");

  const killedGh = join(fakeBin, "gh-killed");
  writeFileSync(killedGh, ["#!/bin/sh", "kill -KILL $$", ""].join("\n"));
  chmodSync(killedGh, 0o755);
  const signaled = await commandSeam(ROOT, process.env, killedGh).request(
    "GET",
    "/repos/o/r",
  );
  expect(signaled.status).toBe(0);
  expect(signaled.body).toBeNull();
  expect(signaled.message).toContain("terminated by signal");
}, 15_000);
