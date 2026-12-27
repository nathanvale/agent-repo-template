import { chmodSync, existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { parsePackage } from "./bootstrap-cli-fixture.ts";
import { write } from "./fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  inherited,
  initRepository,
} from "./git-fixture.ts";
import { spawnBounded } from "./process.ts";

const ROOT = join(import.meta.dir, "../..");

export function withScripts(root: string): string {
  const files: ReadonlyArray<readonly [string, string]> = [
    [
      "scripts/skip-branch-gates.ts",
      "generated-repository/scripts/skip-branch-gates.ts",
    ],
    ["scripts/branch-base.ts", "generated-repository/scripts/branch-base.ts"],
    [
      "scripts/fallow-process.ts",
      "generated-repository/scripts/fallow-process.ts",
    ],
    ["scripts/strict-text.ts", "generated-repository/scripts/strict-text.ts"],
    [
      "scripts/refusal-entry.ts",
      "generated-repository/scripts/refusal-entry.ts",
    ],
    ["scripts/git-environment.ts", "scripts/git-environment.ts"],
  ];
  for (const [into, from] of files) {
    const source = join(ROOT, from);
    if (existsSync(source)) write(root, into, readFileSync(source, "utf8"));
  }
  const generatedPackage = parsePackage(
    readFileSync(
      join(ROOT, "generated-repository/settings/package.json"),
      "utf8",
    ),
  );
  write(
    root,
    "package.json",
    `${JSON.stringify(
      {
        name: "fixture-repo",
        private: true,
        scripts: {
          check: generatedPackage.scripts.check,
          "check:static": "bun -e \"console.log('STATIC_OK')\"",
          "check:skip-branch-gates":
            generatedPackage.scripts["check:skip-branch-gates"],
          "check:branch":
            "bun -e \"console.log('BRANCH_GATES_RAN:' + (process.env.BASE ?? '<unset>')); process.exit(process.env.FAKE_GATE_REFUSES === '1' ? 1 : 0)\"",
        },
      },
      null,
      2,
    )}\n`,
  );
  return root;
}

function withFakeTurbo(root: string): string {
  const binDir = join(root, "fake-bin");
  const turboPath = join(binDir, "turbo");
  write(
    root,
    "fake-bin/turbo",
    "#!/bin/sh\necho 'Tasks: 2 successful, 2 total'\nexit 0\n",
  );
  chmodSync(turboPath, 0o755);
  return binDir;
}

export function repository(
  folder: (prefix: string) => string,
  withBase: boolean,
): string {
  const repo = join(folder("skip-branch-gates-"), "repo");
  initRepository(repo);
  const { sha } = commitIn(repo, "base", { "README.md": "base\n" });
  if (withBase) git(repo, "update-ref", "refs/remotes/origin/main", sha);
  return withScripts(repo);
}

export function runSkip(
  root: string,
  extra: Readonly<Record<string, string | undefined>> = {},
  args: readonly string[] = [],
) {
  return spawnBounded(
    [process.execPath, "scripts/skip-branch-gates.ts", ...args],
    {
      cwd: root,
      env: {
        ...inherited(),
        ...gitEnv,
        BASE: undefined,
        BRANCH_GATES: undefined,
        NO_COLOR: "1",
        ...extra,
      },
      processGroup: true,
    },
  );
}

export function runCheckScript(
  root: string,
  extra: Readonly<Record<string, string | undefined>> = {},
) {
  const binDir = withFakeTurbo(root);
  const currentPath = process.env.PATH ?? "";
  return spawnBounded(
    ["sh", "-c", '"$1" run check 2>&1', "sh", process.execPath],
    {
      cwd: root,
      env: {
        ...inherited(),
        ...gitEnv,
        PATH: `${binDir}${delimiter}${currentPath}`,
        BASE: undefined,
        BRANCH_GATES: undefined,
        NO_COLOR: "1",
        ...extra,
      },
      processGroup: true,
    },
  );
}
