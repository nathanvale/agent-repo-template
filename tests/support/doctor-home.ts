import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const installKeys = {
  turborepo: "nathanvale-skills-vendored@nathanvale-vendored",
  "domain-modeling": "mattpocock-skills@mattpocock",
  "taxonomy-design": "nathanvale-skills@nathanvale",
} as const;

export type InstalledSkill = keyof typeof installKeys;

const agentMarkers = [
  "CLAUDECODE",
  "AI_AGENT",
  "CODEX_SANDBOX",
  "CODEX_THREAD_ID",
  "GEMINI_CLI",
  "CURSOR_AGENT",
  "COPILOT_CLI",
  "AGENT",
  "NO_COLOR",
  "TURBO_TELEMETRY_DISABLED",
  "TURBO_CONFIG_DIR_PATH",
  "DO_NOT_TRACK",
  "XDG_CONFIG_HOME",
];

export function sessionFreeEnvironment(
  extra: Readonly<Record<string, string>> = {},
): Record<string, string | undefined> {
  const environment: Record<string, string | undefined> = { ...process.env };
  for (const name of agentMarkers) delete environment[name];
  return { ...environment, ...extra };
}

function readInstalledPlugins(home: string): Record<string, unknown> {
  const file = join(home, ".claude", "plugins", "installed_plugins.json");
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    const plugins: unknown =
      typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
        ? Object.getOwnPropertyDescriptor(parsed, "plugins")?.value
        : undefined;
    if (
      typeof plugins === "object" &&
      plugins !== null &&
      !Array.isArray(plugins)
    )
      return Object.fromEntries(Object.entries(plugins));
  } catch {
    return {};
  }
  return {};
}

function writeInstalledPlugins(
  home: string,
  plugins: Record<string, unknown>,
): void {
  const record = join(home, ".claude", "plugins");
  mkdirSync(record, { recursive: true });
  writeFileSync(
    join(record, "installed_plugins.json"),
    JSON.stringify({ version: 2, plugins }),
  );
}

export function installSkills(
  home: string,
  skills: readonly InstalledSkill[],
): void {
  const plugins = readInstalledPlugins(home);
  for (const key of Object.values(installKeys)) delete plugins[key];
  for (const skill of skills) {
    const installPath = join(home, "plugin-cache", skill);
    const folder =
      skill === "turborepo"
        ? join(installPath, "skills", skill)
        : join(installPath, "skills", "engineering", skill);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), `---\nname: ${skill}\n---\n`);
    plugins[installKeys[skill]] = [{ scope: "user", installPath }];
  }
  writeInstalledPlugins(home, plugins);
}

export function installLanguageServer(home: string): string {
  const installPath = join(home, "plugin-cache", "typescript-lsp");
  mkdirSync(installPath, { recursive: true });
  const file = join(installPath, ".lsp.json");
  writeFileSync(
    file,
    JSON.stringify({
      typescript: {
        command: "tsc",
        args: ["--lsp", "--stdio"],
        extensionToLanguage: { ".ts": "typescript" },
      },
    }),
  );
  const plugins = readInstalledPlugins(home);
  plugins["typescript-lsp@local"] = [{ scope: "user", installPath }];
  writeInstalledPlugins(home, plugins);
  return file;
}

export function turboSettings(home: string, enabled: boolean): string {
  const folder = join(home, "Library", "Application Support", "turborepo");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "telemetry.json");
  writeFileSync(file, JSON.stringify({ telemetry_enabled: enabled }));
  return file;
}

export function filesUnder(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}
