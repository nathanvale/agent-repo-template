import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Linter } from "eslint";
import tseslint from "typescript-eslint";
import entryRules from "../../config/entry-rules.mjs";
import { spawnBounded } from "./process.ts";
import { testFolder } from "./test-folder.ts";

export type EntryRun = {
  readonly exit: number;
  readonly stderr: string;
  readonly stdout: string;
};

export function runFromDeletedFolder(
  file: string,
  args: readonly string[] = [],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<EntryRun> {
  const gone = testFolder("refusal-entry-gone-");
  return spawnBounded(
    [
      "sh",
      "-c",
      'cd "$1" && rmdir "$1" && shift && exec "$@"',
      "sh",
      gone,
      process.execPath,
      file,
      ...args,
    ],
    { env, processGroup: true },
  );
}

export const unreadableArgumentsCause =
  "the planted argument list is unreadable";

export function runWithUnreadableArguments(file: string): Promise<EntryRun> {
  const folder = testFolder("refusal-entry-arguments-");
  const preload = join(folder, "unreadable-arguments.ts");
  writeFileSync(
    preload,
    `Object.defineProperty(process, "argv", {
  get() {
    throw new Error(${JSON.stringify(unreadableArgumentsCause)});
  },
});
`,
  );
  return spawnBounded([process.execPath, "--preload", preload, file], {
    cwd: folder,
    processGroup: true,
  });
}

export function refusalLine(check: string): RegExp {
  const escaped = check.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped}: \\S[^\\n]* Repair: \\S`, "m");
}

export function entryRuleHits(source: string): string[] {
  return new Linter({ configType: "flat" })
    .verify(
      source,
      [
        {
          files: ["**/*.ts"],
          languageOptions: { parser: tseslint.parser },
          plugins: { repository: entryRules },
          rules: { "repository/entry-names-repair": "error" },
        },
      ],
      "entry.ts",
    )
    .map(({ message }) => message);
}
