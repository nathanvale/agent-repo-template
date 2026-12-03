import { accessSync, constants, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

export type AgentCheck = {
  readonly status: "ok" | "WARN";
  readonly check: string;
  readonly detail: string;
};

export type AgentEnvironment = Readonly<Record<string, string | undefined>>;

export type AgentCheckOptions = {
  readonly home?: string | undefined;
  readonly environment: AgentEnvironment;
};

type SkillInstall = {
  readonly skill: string;
  readonly pluginKey: string;
  readonly installCommand: string;
};

const agentSessionMarkers = [
  "CLAUDECODE",
  "AI_AGENT",
  "CODEX_SANDBOX",
  "CODEX_THREAD_ID",
  "GEMINI_CLI",
  "CURSOR_AGENT",
  "COPILOT_CLI",
] as const;

const skillInstalls: readonly SkillInstall[] = [
  {
    skill: "turborepo",
    pluginKey: "nathanvale-skills-vendored@nathanvale-vendored",
    installCommand:
      "claude plugin marketplace add nathanvale/skills-vendored && claude plugin install nathanvale-skills-vendored@nathanvale-vendored",
  },
  {
    skill: "domain-modeling",
    pluginKey: "mattpocock-skills@mattpocock",
    installCommand:
      "claude plugin marketplace add mattpocock/skills && claude plugin install mattpocock-skills@mattpocock",
  },
  {
    skill: "taxonomy-design",
    pluginKey: "nathanvale-skills@nathanvale",
    installCommand:
      "claude plugin marketplace add nathanvale/skills && claude plugin install nathanvale-skills@nathanvale",
  },
];

function own(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function readable(path: string): boolean {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function skillFileIn(installPath: string, skill: string): string | undefined {
  const flat = join(installPath, "skills", skill, "SKILL.md");
  if (readable(flat)) return flat;
  for (const category of categoryFolders(join(installPath, "skills"))) {
    const nested = join(installPath, "skills", category, skill, "SKILL.md");
    if (readable(nested)) return nested;
  }
  return undefined;
}

function categoryFolders(skillsFolder: string): readonly string[] {
  try {
    return readdirSync(skillsFolder);
  } catch {
    return [];
  }
}

function installedSkillFile(
  home: string,
  install: SkillInstall,
): string | undefined {
  const record = join(home, ".claude", "plugins", "installed_plugins.json");
  const installs = own(own(readJson(record), "plugins"), install.pluginKey);
  if (!Array.isArray(installs)) return undefined;
  const entries: readonly unknown[] = installs;
  for (const entry of entries) {
    const installPath = own(entry, "installPath");
    if (typeof installPath !== "string") continue;
    const found = skillFileIn(installPath, install.skill);
    if (found !== undefined) return found;
  }
  return undefined;
}

function agentEnvCheck(environment: AgentEnvironment): AgentCheck {
  const markers = agentSessionMarkers.filter((name) => {
    const value = environment[name];
    return value !== undefined && value !== "";
  });
  if (markers.length === 0)
    return {
      status: "ok",
      check: "agent-env",
      detail: "no agent session detected.",
    };
  const missing = (["AGENT", "NO_COLOR"] as const).filter(
    (name) => environment[name] !== "1",
  );
  if (missing.length === 0)
    return {
      status: "ok",
      check: "agent-env",
      detail:
        "this agent session has the agent environment (AGENT=1 and NO_COLOR=1).",
    };
  return {
    status: "WARN",
    check: "agent-env",
    detail: `this agent session (${markers.join(", ")}) lacks the agent environment: ${missing.map((name) => `${name}=1`).join(" and ")} missing. Repair: export AGENT=1 NO_COLOR=1 in this agent's environment.`,
  };
}

function skillChecks(home: string): readonly AgentCheck[] {
  const missing = skillInstalls.filter(
    (install) => installedSkillFile(home, install) === undefined,
  );
  const present = skillInstalls.filter((install) => !missing.includes(install));
  return [
    ...missing.map(
      (install): AgentCheck => ({
        status: "WARN",
        check: `skill-${install.skill}`,
        detail: `Claude Code has no ${install.skill} skill under ${home} (plugin ${install.pluginKey}). Repair: ${install.installCommand}`,
      }),
    ),
    ...(present.length === 0
      ? []
      : [
          {
            status: "ok",
            check: "skills",
            detail: `${present.map((install) => install.skill).join(", ")} installed (${present.map((install) => install.pluginKey).join(", ")}).`,
          } satisfies AgentCheck,
        ]),
  ];
}

function telemetryFiles(
  home: string,
  environment: AgentEnvironment,
  homeGiven: boolean,
): readonly string[] {
  const turboConfig = environment["TURBO_CONFIG_DIR_PATH"];
  if (turboConfig !== undefined && turboConfig !== "")
    return [join(turboConfig, "turborepo", "telemetry.json")];
  const xdg = environment["XDG_CONFIG_HOME"];
  return [
    join(home, "Library", "Application Support", "turborepo", "telemetry.json"),
    ...(!homeGiven && xdg !== undefined && xdg !== ""
      ? [join(xdg, "turborepo", "telemetry.json")]
      : []),
    join(home, ".config", "turborepo", "telemetry.json"),
  ];
}

const telemetryRepair = "Repair: run bunx turbo telemetry disable.";

function telemetryCheck(
  home: string,
  environment: AgentEnvironment,
  homeGiven: boolean,
): AgentCheck {
  const disabled = (["TURBO_TELEMETRY_DISABLED", "DO_NOT_TRACK"] as const).find(
    (name) => environment[name] === "1" || environment[name] === "true",
  );
  if (disabled !== undefined)
    return {
      status: "ok",
      check: "telemetry",
      detail: `Turborepo telemetry is off (${disabled}).`,
    };
  for (const file of telemetryFiles(home, environment, homeGiven)) {
    if (!readable(file)) continue;
    const enabled = own(readJson(file), "telemetry_enabled");
    if (enabled === false)
      return {
        status: "ok",
        check: "telemetry",
        detail: "Turborepo telemetry is off (settings file).",
      };
    return {
      status: "WARN",
      check: "telemetry",
      detail: `Turborepo telemetry is on (${file}). ${telemetryRepair}`,
    };
  }
  return {
    status: "WARN",
    check: "telemetry",
    detail: `Turborepo telemetry is on: no TURBO_TELEMETRY_DISABLED or settings file turns it off. ${telemetryRepair}`,
  };
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function isTypeScriptCommand(command: string): boolean {
  return (
    command === "tsc" ||
    command.endsWith("/tsc") ||
    command.toLowerCase().includes("typescript")
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasValidExtensionToLanguage(config: unknown): boolean {
  const extensions = own(config, "extensionToLanguage");
  if (!isPlainRecord(extensions)) return false;
  const entries = Object.entries(extensions);
  return (
    entries.length > 0 &&
    entries.every(
      ([extension, language]) =>
        extension.startsWith(".") &&
        extension.length > 1 &&
        nonEmptyString(language) !== undefined,
    )
  );
}

function handlesTypeScriptExtension(config: unknown): boolean {
  const extensions = own(config, "extensionToLanguage");
  return (
    nonEmptyString(own(extensions, ".ts")) !== undefined ||
    nonEmptyString(own(extensions, ".tsx")) !== undefined
  );
}

function isTypeScriptLanguageServer(name: string, config: unknown): boolean {
  const command = nonEmptyString(own(config, "command"));
  if (command === undefined) return false;
  if (!hasValidExtensionToLanguage(config)) return false;
  return (
    name.toLowerCase().includes("typescript") ||
    isTypeScriptCommand(command) ||
    handlesTypeScriptExtension(config)
  );
}

function hasTypeScriptServerIn(servers: unknown): boolean {
  if (!isPlainRecord(servers)) return false;
  return Object.entries(servers).some(([name, config]) =>
    isTypeScriptLanguageServer(name, config),
  );
}

function resolvePluginFile(
  installPath: string,
  entry: string,
): string | undefined {
  const trimmed = entry.trim();
  if (trimmed === "" || isAbsolute(trimmed)) return undefined;
  const root = resolve(installPath);
  const candidate = resolve(root, trimmed);
  const rel = relative(root, candidate);
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return candidate;
}

function configuredLspEntry(
  installPath: string,
  pluginPath: string,
  entry: unknown,
): string | undefined {
  if (typeof entry === "string") {
    const target = resolvePluginFile(installPath, entry);
    if (target !== undefined && hasTypeScriptServerIn(readJson(target)))
      return target;
    return undefined;
  }
  if (hasTypeScriptServerIn(entry)) return pluginPath;
  return undefined;
}

function configuredPluginLspServers(
  installPath: string,
  pluginPath: string,
  lspServers: unknown,
): string | undefined {
  if (Array.isArray(lspServers)) {
    for (const entry of lspServers) {
      const found = configuredLspEntry(installPath, pluginPath, entry);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  return configuredLspEntry(installPath, pluginPath, lspServers);
}

function installedPluginPaths(home: string): string[] {
  const record = join(home, ".claude", "plugins", "installed_plugins.json");
  const plugins = own(readJson(record), "plugins");
  if (!isPlainRecord(plugins)) return [];
  const paths: string[] = [];
  for (const installs of Object.values(plugins)) {
    if (!Array.isArray(installs)) continue;
    for (const entry of installs) {
      const installPath = own(entry, "installPath");
      if (typeof installPath === "string") paths.push(installPath);
    }
  }
  return paths;
}

function configuredLanguageServer(home: string): string | undefined {
  for (const installPath of installedPluginPaths(home)) {
    const manifest = join(installPath, ".lsp.json");
    if (hasTypeScriptServerIn(readJson(manifest))) return manifest;
    const plugin = join(installPath, ".claude-plugin", "plugin.json");
    const configured = configuredPluginLspServers(
      installPath,
      plugin,
      own(readJson(plugin), "lspServers"),
    );
    if (configured !== undefined) return configured;
  }
  return undefined;
}

function languageServerCheck(
  home: string,
  environment: AgentEnvironment,
): AgentCheck {
  const active = agentSessionMarkers.filter((name) =>
    Boolean(environment[name]),
  );
  if (active.length === 0)
    return {
      status: "ok",
      check: "language-server",
      detail: "no agent session detected.",
    };
  const configured = configuredLanguageServer(home);
  if (configured !== undefined)
    return {
      status: "ok",
      check: "language-server",
      detail: `TypeScript language server configured (${configured}).`,
    };
  return {
    status: "WARN",
    check: "language-server",
    detail: `this agent session (${active.join(", ")}) has no TypeScript language server configured. Repair: install a Claude Code plugin that configures tsc --lsp --stdio in .lsp.json or plugin.json (fallback: bun check --no-script).`,
  };
}

export function agentChecks(options: AgentCheckOptions): readonly AgentCheck[] {
  const home = options.home ?? homedir();
  return [
    agentEnvCheck(options.environment),
    languageServerCheck(home, options.environment),
    ...skillChecks(home),
    telemetryCheck(home, options.environment, options.home !== undefined),
  ];
}
