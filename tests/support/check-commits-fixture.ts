import { copyFileSync, mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { bunSupportFloor } from "./bun-pin.ts";
import { doctorSources, ownedFolders } from "./fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "./git-fixture.ts";
import { readRealToolchainPin } from "./mise-fixture.ts";

const repoPin: string = readRealToolchainPin();
import { type SignalAt, spawnBounded } from "./process.ts";

export const repository = join(import.meta.dir, "../..");
const sources = [...doctorSources, "repository.json"];
const { scripts: production } = (await Bun.file(
  join(repository, "package.json"),
).json()) as { scripts: Record<string, string> };
export const markers = {
  typecheck: "test ! -e type-error",
  lint: "test ! -e lint-error",
};

function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export function commitsScript(entry: string): string {
  return `bun ${shellQuoted(entry)} commits check`;
}

export function manifest(pin: string, scripts: Record<string, string>): string {
  return JSON.stringify({
    ...bunSupportFloor(pin),
    scripts: {
      "check:commits": commitsScript(join(repository, "src", "cli.ts")),
      doctor: production.doctor,
      ...scripts,
    },
  });
}

export function linkedCheckout(root: string): string {
  const caller = join(dirname(root), "caller");
  git(root, "worktree", "add", "--quiet", "--detach", caller);
  for (const path of sources) {
    mkdirSync(dirname(join(caller, path)), { recursive: true });
    copyFileSync(join(root, path), join(caller, path));
  }
  symlinkSync(join(repository, "node_modules"), join(caller, "node_modules"));
  return caller;
}

function parsedOrUndefined(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function transcriptLines(stdout: string): string[] {
  const envelope: unknown = parsedOrUndefined(stdout);
  const result: unknown =
    typeof envelope === "object" && envelope !== null
      ? Reflect.get(envelope, "result")
      : undefined;
  const data: unknown =
    typeof result === "object" && result !== null
      ? Reflect.get(result, "data")
      : undefined;
  const transcript: unknown =
    typeof data === "object" && data !== null
      ? Reflect.get(data, "transcript")
      : undefined;
  return typeof transcript === "string"
    ? transcript.split("\n")
    : stdout.split("\n");
}

export function verdicts(lines: readonly string[]): string[] {
  return lines.filter((line) => /^(GREEN|RED) /.test(line));
}

export function checkCommitsFixture() {
  const folder = ownedFolders();

  function repositoryAt({ pin = repoPin, scripts = markers } = {}) {
    const root = join(folder("check-commits-repo-"), "repo");
    for (const path of sources) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      copyFileSync(join(repository, path), join(root, path));
    }
    symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
    initRepository(root);
    const commit = (
      subject: string,
      changes: Record<string, string | null>,
      body?: string,
    ) => commitIn(root, subject, changes, body);
    const base = commit("base", {
      ".gitignore": "node_modules\n",
      ...(pin === repoPin
        ? {}
        : {
            "mise.toml": `min_version = "2026.11.13"\n\n[tools]\nbun = "${pin}"\n`,
          }),
      "package.json": manifest(pin, scripts),
    });
    return { root, base, commit };
  }

  async function checkCommits(
    root: string,
    args: string[],
    env: Record<string, string> = {},
    {
      signalAt,
      ownGroup = false,
    }: { signalAt?: SignalAt; ownGroup?: boolean } = {},
  ) {
    const temporary = folder("check-commits-tmp-");
    const entry = [
      process.execPath,
      "run",
      "check:commits",
      ...args,
      "--root",
      ".",
      "--json",
    ];
    const run = await spawnBounded(
      ownGroup
        ? ["perl", "-e", "setpgrp(0, 0); exec @ARGV or die", ...entry]
        : entry,
      {
        cwd: root,
        env: { ...inherited(), ...gitEnv, TMPDIR: temporary, ...env },
        signalAt,
      },
    );
    return {
      ...run,
      temporary,
      lines: transcriptLines(run.stdout),
    };
  }

  return { folder, repositoryAt, checkCommits };
}
