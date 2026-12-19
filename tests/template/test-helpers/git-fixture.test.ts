import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders } from "../../support/fixture-files.ts";
import { commit, git, initRepository } from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import {
  bootstrapRow,
  kernelRowFixture,
  withEnvironment,
} from "../../support/recipe-fixture.ts";
import {
  hardenedGitEnvironment,
  recordedGitEnvironment,
} from "../../support/recorded-git-environment-fixture.ts";

const folder = ownedFolders();
const run = kernelRowFixture();
const identityVariables = [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "EMAIL",
];

function callerWithoutGitIdentity(
  home: string,
): Record<string, string | undefined> {
  return Object.fromEntries([
    ...Object.entries(process.env).filter(
      ([name]) => !identityVariables.includes(name),
    ),
    ["HOME", home],
    ["XDG_CONFIG_HOME", home],
  ]);
}

const poisonedGitHardening: Readonly<Record<string, string>> = {
  GIT_OPTIONAL_LOCKS: "1",
  GIT_NO_LAZY_FETCH: "0",
  GIT_TERMINAL_PROMPT: "1",
  GIT_NO_REPLACE_OBJECTS: "0",
};

test("the template git fixture commits with maintenance.auto false and gc.auto 0", () => {
  const repo = join(folder("git-fixture-"), "repo");
  initRepository(repo);
  commit(repo, "initial", { "note.txt": "ok\n" });
  expect({
    maintenanceAuto: git(repo, "config", "--get", "maintenance.auto"),
    gcAuto: git(repo, "config", "--get", "gc.auto"),
  }).toEqual({
    maintenanceAuto: "false",
    gcAuto: "0",
  });
});

test("the template git fixture hardens every git call against caller lock, fetch, prompt and replace settings", async () => {
  const repo = join(folder("git-fixture-hardening-"), "repo");
  const recorded = recordedGitEnvironment(folder("git-fixture-bin-"));
  await withEnvironment(
    { ...poisonedGitHardening, PATH: recorded.path },
    () => {
      initRepository(repo);
      commit(repo, "initial", { "note.txt": "ok\n" });
      return Promise.resolve();
    },
  );
  const calls = recorded.calls();
  expect(calls.length).toBeGreaterThan(0);
  expect(
    calls.filter((call) => !call.startsWith(`${hardenedGitEnvironment} `)),
  ).toEqual([]);
});

test(
  "the shipped git fixture test passes in a bootstrapped generated repository",
  async () => {
    const { destination, request } = run();
    await bootstrapRow(request);
    const recorded = recordedGitEnvironment(folder("git-fixture-gen-bin-"));
    const result = await spawnBounded(
      [process.execPath, "test", "tests/git-fixture.test.ts"],
      {
        cwd: destination,
        env: {
          ...callerWithoutGitIdentity(folder("git-fixture-home-")),
          ...poisonedGitHardening,
          PATH: recorded.path,
        },
        processGroup: true,
      },
    );
    const calls = recorded.calls();
    expect({
      exit: result.exit,
      passed: result.stderr.includes("\n 1 pass\n 0 fail\n"),
      called: calls.length > 0,
      unhardened: calls.filter(
        (call) => !call.startsWith(`${hardenedGitEnvironment} `),
      ),
    }).toEqual({ exit: 0, passed: true, called: true, unhardened: [] });
  },
  processWatchdog(1),
);

test(
  "the workspace git fixture test passes in a bootstrapped Workspace repository and hardens every git call",
  async () => {
    const { destination, request } = run();
    await bootstrapRow({
      ...request,
      layout: { kind: "workspace", frontDoorPackage: "packages/demo" },
    });
    mkdirSync(join(destination, "node_modules/@repo"), { recursive: true });
    symlinkSync(
      join(destination, "packages/test-support"),
      join(destination, "node_modules/@repo/test-support"),
    );
    const recorded = recordedGitEnvironment(folder("git-fixture-ws-bin-"));
    const result = await spawnBounded(
      [
        process.execPath,
        "test",
        "packages/repository-checks/tests/git-fixture.test.ts",
      ],
      {
        cwd: destination,
        env: {
          ...callerWithoutGitIdentity(folder("git-fixture-home-")),
          ...poisonedGitHardening,
          PATH: recorded.path,
        },
        processGroup: true,
      },
    );
    const calls = recorded.calls();
    expect({
      exit: result.exit,
      passed: result.stderr.includes("\n 1 pass\n 0 fail\n"),
      called: calls.length > 0,
      unhardened: calls.filter(
        (call) => !call.startsWith(`${hardenedGitEnvironment} `),
      ),
    }).toEqual({ exit: 0, passed: true, called: true, unhardened: [] });
  },
  processWatchdog(1),
);
