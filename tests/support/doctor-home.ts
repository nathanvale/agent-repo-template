import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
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

export function installSkills(
  home: string,
  skills: readonly InstalledSkill[],
): void {
  const plugins: Record<string, unknown> = {};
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
  const record = join(home, ".claude", "plugins");
  mkdirSync(record, { recursive: true });
  writeFileSync(
    join(record, "installed_plugins.json"),
    JSON.stringify({ version: 2, plugins }),
  );
}

export function installLanguageServer(home: string): string {
  const folder = join(home, ".claude");
  mkdirSync(folder, { recursive: true });
  const file = join(folder, "settings.json");
  writeFileSync(
    file,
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
