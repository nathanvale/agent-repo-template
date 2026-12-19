import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import {
  gateScopeProblems,
  gateScopeSources,
  readGateScopes,
} from "../../support/gate-scopes.ts";

const folder = ownedFolders();

const listed = Bun.spawnSync(["git", "ls-files", "-z"], {
  cwd: ROOT,
  env: { PATH: process.env.PATH, HOME: process.env.HOME },
  stdout: "pipe",
  stderr: "pipe",
  timeout: 10_000,
  killSignal: "SIGKILL",
});
const tracked = listed.stdout
  .toString()
  .split("\0")
  .filter((path) => path !== "");

const done = "Done when the gate scopes test passes.";

function copiedRoot(except?: string): string {
  const root = folder("gate-scopes-");
  for (const source of gateScopeSources) {
    if (source === except) continue;
    mkdirSync(dirname(join(root, source)), { recursive: true });
    writeFileSync(join(root, source), readFileSync(join(ROOT, source)));
  }
  return root;
}

function rootWith(source: string, from: string, to: string): string {
  const text = readFileSync(join(ROOT, source), "utf8");
  expect(text.split(from).length, `${source} holds ${from} once`).toBe(2);
  const root = copiedRoot();
  writeFileSync(join(root, source), text.replace(from, to));
  return root;
}

test("positive control: every gate scope in the template's own tree matches a tracked file", () => {
  expect(listed.exitCode, listed.stderr.toString()).toBe(0);
  const scopes = readGateScopes(ROOT);
  expect([...new Set(scopes.map((scope) => scope.source))]).toEqual([
    "eslint.config.mjs",
    ".fallowrc.json",
    ".changeset/config.json",
    "tsconfig.json",
    "recorded-hits/file-size.json",
    "recorded-hits/eslint-suppressions.json",
    "recorded-hits/fallow-health.json",
    "recorded-hits/fallow-approvals.json",
    "glue-recorded.json",
  ]);
  expect(gateScopeProblems(scopes, tracked)).toEqual([]);
});

test.each<[string, string, string, string]>([
  ["ESLint", "eslint.config.mjs", '"src/pin/**/*.ts"', "src/pins/**/*.ts"],
  ["Fallow", ".fallowrc.json", '"src/kernel-trial/**"', "src/kernel-trials/**"],
  [
    "Changesets",
    ".changeset/config.json",
    '"src/shared/token-substitution.ts"',
    "src/shared/token-substitutions.ts",
  ],
  ["TypeScript", "tsconfig.json", '"scripts/**/*.ts"', "script/**/*.ts"],
])(
  "silent zero: a %s glob renamed to match nothing is refused, naming the pattern",
  (gate, source, from, to) => {
    const root = rootWith(source, from, JSON.stringify(to));
    expect(gateScopeProblems(readGateScopes(root), tracked)).toEqual([
      `${source} pattern ${JSON.stringify(to)} matches no tracked file, so the ${gate} gate checks nothing there and passes. Repair: point the pattern at the files it should check, or remove it from ${source}. ${done}`,
    ]);
  },
);

test.each<[string, string, string, string, string]>([
  [
    "File size gate",
    "recorded-hits/file-size.json",
    '"recorded-hits/fallow-health.json"',
    '"recorded-hits/retired-health.json"',
    "recorded-hits/retired-health.json",
  ],
  [
    "ESLint",
    "glue-recorded.json",
    '"scripts/check-names.ts"',
    '"scripts/retired-names.ts"',
    "scripts/retired-names.ts",
  ],
  [
    "Fallow",
    "recorded-hits/fallow-approvals.json",
    "boundary-call-violation:scripts/check-file-size.ts:",
    "boundary-call-violation:scripts/retired-file-size.ts:",
    "scripts/retired-file-size.ts",
  ],
  [
    "Names check",
    "recorded-hits/names-check.json",
    '"hits": []',
    '"hits": [{ "path": "scripts/retired-names.ts" }]',
    "scripts/retired-names.ts",
  ],
])(
  "a %s recorded-hit or allow-list entry naming a file that no longer exists is refused, naming the entry",
  (gate, source, from, to, path) => {
    const root = rootWith(source, from, to);
    expect(gateScopeProblems(readGateScopes(root), tracked)).toEqual([
      `${source} entry ${JSON.stringify(path)} names a file that no longer exists, so it excuses nothing in the ${gate} gate. Repair: remove the entry from ${source}, or move it to the file's new path. ${done}`,
    ]);
  },
);

test.each([".fallowrc.json", "eslint.config.mjs"])(
  "a registered source %s that is absent, as after a rename, is refused rather than read as no scope",
  (source) => {
    const root = copiedRoot(source);
    expect(gateScopeProblems(readGateScopes(root), tracked)).toEqual([
      `${source} does not exist, so no gate scope is read from it and the gate that reads it is checked against nothing. Repair: restore ${source}, or register its new name in tests/support/gate-scopes.ts. ${done}`,
    ]);
  },
);

test("an ESLint files entry written as a single-quoted literal is read, so a renamed one is refused", () => {
  const root = rootWith(
    "eslint.config.mjs",
    '"src/pin/**/*.ts"',
    "'src/pins/**/*.ts'",
  );
  expect(gateScopeProblems(readGateScopes(root), tracked)).toEqual([
    `eslint.config.mjs pattern "src/pins/**/*.ts" matches no tracked file, so the ESLint gate checks nothing there and passes. Repair: point the pattern at the files it should check, or remove it from eslint.config.mjs. ${done}`,
  ]);
});

test("an ESLint files entry that is not a string literal is refused rather than counted as no pattern", () => {
  const root = rootWith("eslint.config.mjs", '"src/pin/**/*.ts"', "pinFiles");
  expect(gateScopeProblems(readGateScopes(root), tracked)).toEqual([
    `eslint.config.mjs files entry "pinFiles" is not a string literal, so the gate scopes test cannot read the ESLint gate's scope from it. Repair: write the entry as a quoted glob in eslint.config.mjs, or teach the reader in tests/support/gate-scopes.ts its form. ${done}`,
  ]);
});

test.each<[string, string, string, string, string, string]>([
  [
    "Fallow",
    ".fallowrc.json",
    "entry",
    '"entry": ["src/cli.ts"',
    '"entry": [123',
    "123",
  ],
  [
    "Fallow",
    ".fallowrc.json",
    "boundaries.zones[].patterns",
    '"patterns": ["src/bootstrap/**"]',
    '"patterns": [{}]',
    "{}",
  ],
  [
    "Changesets",
    ".changeset/config.json",
    "changedFilePatterns",
    '"kernel-pin.json"',
    "null",
    "null",
  ],
  [
    "TypeScript",
    "tsconfig.json",
    "include",
    '"tests/**/*.ts"',
    "false",
    "false",
  ],
  [
    "Names check",
    "recorded-hits/names-check.json",
    "hits[].path",
    '"hits": []',
    '"hits": [{ "path": 7 }]',
    "7",
  ],
  [
    "ESLint",
    "glue-recorded.json",
    "hits[].path",
    '"path": "scripts/check-names.ts"',
    '"path": ["scripts/check-names.ts"]',
    '["scripts/check-names.ts"]',
  ],
])(
  "a %s item in %s %s that is not a string is refused rather than counted as no scope",
  (gate, source, name, from, to, item) => {
    const root = rootWith(source, from, to);
    expect(gateScopeProblems(readGateScopes(root), tracked)).toEqual([
      `${source} ${name} holds ${item}, which is not a string, so the gate scopes test cannot read the ${gate} gate's scope from it. Repair: write it as a string in ${source}, or remove it. ${done}`,
    ]);
  },
);

test.each([
  ["not a literal array", "filePatterns"],
  ["an empty array", "[]"],
])(
  "an ESLint files value that is %s is refused rather than read as no pattern",
  (_kind, value) => {
    const root = rootWith(
      "eslint.config.mjs",
      'files: ["**/*.ts.txt"]',
      `files: ${value}`,
    );
    expect(gateScopeProblems(readGateScopes(root), tracked)).toEqual([
      `eslint.config.mjs files value ${JSON.stringify(value)} is not a non-empty array of string literals, so the gate scopes test cannot read the ESLint gate's scope from it. Repair: write files as a non-empty array of quoted globs in eslint.config.mjs, or teach the reader in tests/support/gate-scopes.ts its form. ${done}`,
    ]);
  },
);
