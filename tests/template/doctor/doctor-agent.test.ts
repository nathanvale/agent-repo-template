import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { agentChecks } from "../../../src/doctor/agent.ts";
import {
  filesUnder,
  installKeys,
  installLanguageServer,
  installSkills,
  sessionFreeEnvironment,
  turboSettings,
} from "../../support/doctor-home.ts";
import { ownedFolders } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const everySkill = ["turborepo", "domain-modeling", "taxonomy-design"] as const;

function ready(home: string) {
  installSkills(home, everySkill);
  installLanguageServer(home);
  turboSettings(home, false);
  return {
    home,
    environment: sessionFreeEnvironment({
      CLAUDECODE: "1",
      AGENT: "1",
      NO_COLOR: "1",
    }),
  };
}

function warnings(options: Parameters<typeof agentChecks>[0]) {
  return agentChecks(options).filter(({ status }) => status === "WARN");
}

test("a ready home and environment give no warning", () => {
  expect(warnings(ready(folder("agent-home-")))).toEqual([]);
});

test("an agent session without AGENT=1 or NO_COLOR=1 gives a finding that repairs both", () => {
  const options = ready(folder("agent-home-"));
  const found = warnings({
    ...options,
    environment: sessionFreeEnvironment({ CLAUDECODE: "1" }),
  });
  expect(found).toEqual([
    {
      status: "WARN",
      check: "agent-env",
      detail:
        "this agent session (CLAUDECODE) lacks the agent environment: AGENT=1 and NO_COLOR=1 missing. Repair: export AGENT=1 NO_COLOR=1 in this agent's environment.",
    },
  ]);
});

test("a session with no agent marker is not asked for AGENT=1", () => {
  const options = ready(folder("agent-home-"));
  expect(
    warnings({ ...options, environment: sessionFreeEnvironment() }),
  ).toEqual([]);
});

test.each(everySkill)(
  "a missing %s skill gives a finding that names its install key and install command",
  (skill) => {
    const home = folder("agent-home-");
    const options = ready(home);
    installSkills(
      home,
      everySkill.filter((name) => name !== skill),
    );
    const [finding, ...rest] = warnings(options);
    expect(rest).toEqual([]);
    expect(finding?.check).toBe(`skill-${skill}`);
    expect(finding?.detail).toContain(`plugin ${installKeys[skill]}`);
    expect(finding?.detail).toContain(`Repair: claude plugin marketplace add `);
    expect(finding?.detail).toContain(
      `claude plugin install ${installKeys[skill]}`,
    );
  },
);

test("a home with no install record gives one finding for each skill", () => {
  const options = ready(folder("agent-home-"));
  const empty = folder("agent-empty-home-");
  turboSettings(empty, false);
  expect(
    warnings({ ...options, home: empty }).map(({ check }) => check),
  ).toEqual([
    "language-server",
    "skill-turborepo",
    "skill-domain-modeling",
    "skill-taxonomy-design",
  ]);
});

test("telemetry left on gives a finding that repairs with turbo telemetry disable", () => {
  const home = folder("agent-home-");
  const options = ready(home);
  turboSettings(home, true);
  const [finding, ...rest] = warnings(options);
  expect(rest).toEqual([]);
  expect(finding?.check).toBe("telemetry");
  expect(finding?.detail).toContain(
    "Repair: run bunx turbo telemetry disable.",
  );
});

test("telemetry with no settings file and no environment switch is on", () => {
  const home = folder("agent-home-");
  const options = ready(home);
  const bare = folder("agent-bare-home-");
  installSkills(bare, everySkill);
  installLanguageServer(bare);
  expect(
    warnings({ ...options, home: bare }).map(({ check }) => check),
  ).toEqual(["telemetry"]);
});

const missingLanguageServerDetail =
  "this agent session (CLAUDECODE) has no TypeScript language server configured. Repair: install a Claude Code plugin that configures tsc --lsp --stdio in .lsp.json or plugin.json (fallback: bun check --no-script).";

test("an agent session without a TypeScript language server entry gives a finding with its Repair and fallback", () => {
  const home = folder("agent-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  const found = warnings({
    home,
    environment: sessionFreeEnvironment({
      CLAUDECODE: "1",
      AGENT: "1",
      NO_COLOR: "1",
    }),
  });
  expect(found).toEqual([
    {
      status: "WARN",
      check: "language-server",
      detail: missingLanguageServerDetail,
    },
  ]);
});

test("an agent session with a typescript server entry lacking a command gives a finding with its Repair and fallback", () => {
  const home = folder("agent-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  const pluginPath = join(home, "plugin-cache", "turborepo");
  writeFileSync(
    join(pluginPath, ".lsp.json"),
    JSON.stringify({
      typescript: {
        extensionToLanguage: { ".ts": "typescript" },
      },
    }),
  );
  const found = warnings({
    home,
    environment: sessionFreeEnvironment({
      CLAUDECODE: "1",
      AGENT: "1",
      NO_COLOR: "1",
    }),
  });
  expect(found).toEqual([
    {
      status: "WARN",
      check: "language-server",
      detail: missingLanguageServerDetail,
    },
  ]);
});

test("an agent session with a typescript server entry lacking extensionToLanguage gives a finding with its Repair and fallback", () => {
  const home = folder("agent-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  const pluginPath = join(home, "plugin-cache", "turborepo");
  writeFileSync(
    join(pluginPath, ".lsp.json"),
    JSON.stringify({
      typescript: {
        command: "tsc",
        args: ["--lsp", "--stdio"],
      },
    }),
  );
  const found = warnings({
    home,
    environment: sessionFreeEnvironment({
      CLAUDECODE: "1",
      AGENT: "1",
      NO_COLOR: "1",
    }),
  });
  expect(found).toEqual([
    {
      status: "WARN",
      check: "language-server",
      detail: missingLanguageServerDetail,
    },
  ]);
});

test("top-level lspServers in Claude Code settings.json does not satisfy the language-server check", () => {
  const home = folder("agent-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  mkdirSync(join(home, ".claude"), { recursive: true });
  writeFileSync(
    join(home, ".claude", "settings.json"),
    JSON.stringify({
      lspServers: {
        typescript: {
          command: "tsc",
          args: ["--lsp", "--stdio"],
          extensionToLanguage: { ".ts": "typescript" },
        },
      },
    }),
  );
  const found = warnings({
    home,
    environment: sessionFreeEnvironment({
      CLAUDECODE: "1",
      AGENT: "1",
      NO_COLOR: "1",
    }),
  });
  expect(found).toEqual([
    {
      status: "WARN",
      check: "language-server",
      detail: missingLanguageServerDetail,
    },
  ]);
});

test("an installed plugin whose plugin.json lspServers points to a relative config file satisfies the language-server check", () => {
  const home = folder("agent-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  const pluginPath = join(home, "plugin-cache", "turborepo");
  mkdirSync(join(pluginPath, ".claude-plugin"), { recursive: true });
  mkdirSync(join(pluginPath, "config"), { recursive: true });
  writeFileSync(
    join(pluginPath, ".claude-plugin", "plugin.json"),
    JSON.stringify({ lspServers: "./config/typescript.json" }),
  );
  writeFileSync(
    join(pluginPath, "config", "typescript.json"),
    JSON.stringify({
      typescript: {
        command: "tsc",
        args: ["--lsp", "--stdio"],
        extensionToLanguage: { ".ts": "typescript" },
      },
    }),
  );
  expect(
    warnings({
      home,
      environment: sessionFreeEnvironment({
        CLAUDECODE: "1",
        AGENT: "1",
        NO_COLOR: "1",
      }),
    }),
  ).toEqual([]);
});

test("an installed plugin whose plugin.json lspServers is an array of config files satisfies the language-server check", () => {
  const home = folder("agent-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  const pluginPath = join(home, "plugin-cache", "turborepo");
  mkdirSync(join(pluginPath, ".claude-plugin"), { recursive: true });
  mkdirSync(join(pluginPath, "config"), { recursive: true });
  writeFileSync(
    join(pluginPath, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      lspServers: ["./config/other.json", "./config/typescript.json"],
    }),
  );
  writeFileSync(
    join(pluginPath, "config", "other.json"),
    JSON.stringify({
      python: {
        command: "pyright-langserver",
        args: ["--stdio"],
        extensionToLanguage: { ".py": "python" },
      },
    }),
  );
  writeFileSync(
    join(pluginPath, "config", "typescript.json"),
    JSON.stringify({
      typescript: {
        command: "tsc",
        args: ["--lsp", "--stdio"],
        extensionToLanguage: { ".ts": "typescript" },
      },
    }),
  );
  expect(
    warnings({
      home,
      environment: sessionFreeEnvironment({
        CLAUDECODE: "1",
        AGENT: "1",
        NO_COLOR: "1",
      }),
    }),
  ).toEqual([]);
});

test("a session with no agent marker is not asked for a language server", () => {
  const home = folder("agent-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  expect(warnings({ home, environment: sessionFreeEnvironment() })).toEqual([]);
});

test("an installed plugin with a .lsp.json TypeScript entry satisfies the language-server check", () => {
  const home = folder("agent-home-");
  installSkills(home, everySkill);
  turboSettings(home, false);
  const pluginPath = join(home, "plugin-cache", "turborepo");
  writeFileSync(
    join(pluginPath, ".lsp.json"),
    JSON.stringify({
      typescript: {
        command: "tsc",
        args: ["--lsp", "--stdio"],
        extensionToLanguage: { ".ts": "typescript" },
      },
    }),
  );
  expect(
    warnings({
      home,
      environment: sessionFreeEnvironment({
        CLAUDECODE: "1",
        AGENT: "1",
        NO_COLOR: "1",
      }),
    }),
  ).toEqual([]);
});

test.each(["TURBO_TELEMETRY_DISABLED", "DO_NOT_TRACK"])(
  "%s=1 turns the telemetry finding off even when the settings file says on",
  (name) => {
    const home = folder("agent-home-");
    const options = ready(home);
    turboSettings(home, true);
    expect(
      warnings({
        ...options,
        environment: { ...options.environment, [name]: "1" },
      }),
    ).toEqual([]);
  },
);

test("TURBO_CONFIG_DIR_PATH turns the telemetry finding off even when the home settings file says on", () => {
  const home = folder("agent-home-");
  const options = ready(home);
  turboSettings(home, true);
  const configFolder = folder("turbo-config-");
  mkdirSync(join(configFolder, "turborepo"), { recursive: true });
  writeFileSync(
    join(configFolder, "turborepo", "telemetry.json"),
    JSON.stringify({ telemetry_enabled: false }),
  );
  expect(
    warnings({
      ...options,
      environment: {
        ...options.environment,
        TURBO_CONFIG_DIR_PATH: configFolder,
      },
    }),
  ).toEqual([]);
});

test("TURBO_CONFIG_DIR_PATH without a settings file reports telemetry on even when the home settings file says off", () => {
  const home = folder("agent-home-");
  const options = ready(home);
  const configFolder = folder("turbo-config-empty-");
  expect(
    warnings({
      ...options,
      environment: {
        ...options.environment,
        TURBO_CONFIG_DIR_PATH: configFolder,
      },
    }).map(({ check }) => check),
  ).toEqual(["telemetry"]);
});

test("the checks only read: a fixture home gains no file", () => {
  const home = folder("agent-home-");
  const options = ready(home);
  turboSettings(home, true);
  const before = filesUnder(home);
  agentChecks(options);
  agentChecks({ ...options, home: folder("agent-empty-home-") });
  expect(filesUnder(home)).toEqual(before);
});
