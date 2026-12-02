import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { turboConfigProblems } from "../../support/turbo-config.ts";

function json(file: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(join(ROOT, file), "utf8"));
  return typeof parsed === "object" && parsed !== null
    ? Object.fromEntries(Object.entries(parsed))
    : {};
}

const homes = [
  ["the template", "turbo.json", "package.json"],
  [
    "a generated repository",
    "generated-repository/settings/turbo.json",
    "generated-repository/settings/package.json",
  ],
] as const;

test.each(homes)(
  "%s has a described task for each script Turborepo runs, no recursive script and every future flag",
  (_home, config, manifest) => {
    expect(turboConfigProblems(json(config), json(manifest).scripts)).toEqual(
      [],
    );
  },
);

const tasks = {
  build: { description: "Builds." },
  test: { description: "Tests." },
};
const flags = {
  errorsOnlyShowHash: true,
  filterUsingTasks: true,
  strictTaskEntrypointSelection: true,
};
const sound = { noUpdateNotifier: true, futureFlags: flags, tasks };

test("a task with no description is refused", () => {
  expect(
    turboConfigProblems(
      { ...sound, tasks: { ...tasks, test: { dependsOn: ["build"] } } },
      {},
    ),
  ).toEqual([
    "turbo.json task test has no description. Repair: write what the task runs and what it caches, so an agent reads it with turbo's agent guidance.",
  ]);
});

test.each(["turbo run test", "bunx turbo run test --affected"])(
  "a test script that calls Turborepo (%s) is refused",
  (command) => {
    expect(turboConfigProblems(sound, { test: command })).toEqual([
      "package.json script test calls Turborepo, and Turborepo runs the script test for the task test. Repair: rename the script that calls Turborepo, so the task cannot start itself.",
    ]);
  },
);

test("a script with another name may call Turborepo, and a task script may name turbo in a path", () => {
  expect(
    turboConfigProblems(sound, {
      check: "bun run lint && turbo run build test",
      test: "bun scripts/turbo-notes.ts",
    }),
  ).toEqual([]);
});

test.each(Object.keys(flags))("a turbo.json without %s is refused", (flag) => {
  expect(
    turboConfigProblems(
      { ...sound, futureFlags: { ...flags, [flag]: undefined } },
      {},
    ),
  ).toEqual([
    `turbo.json futureFlags does not set ${flag} to true. Repair: set it, as the skills repository's turbo.json does.`,
  ]);
});

test("a turbo.json without noUpdateNotifier is refused", () => {
  expect(
    turboConfigProblems({ ...sound, noUpdateNotifier: undefined }, {}),
  ).toEqual([
    "turbo.json does not set noUpdateNotifier to true. Repair: set it, so Turborepo's update notice never reaches an agent.",
  ]);
});
