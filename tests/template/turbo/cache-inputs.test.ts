import { describe, expect, test } from "bun:test";
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { processWatchdog } from "../../support/process.ts";
import {
  addScript,
  copyForSuite,
  dryRun,
  jsonObject,
  rewriteJson,
  summarizedRun,
  templateCopy,
  type TaskRows,
} from "../../support/turbo-fixture.ts";

type InputChange =
  | { readonly file: string }
  | { readonly env: Readonly<Record<string, string>> };

type InputRow = {
  readonly input: string;
  readonly change: InputChange;
  readonly invalidates: readonly string[];
  readonly global?: true;
};

const everyTask: readonly string[] = ["build", "test"];

function flipped(variable: string, value: string): string {
  return process.env[variable] === value ? `not-${value}` : value;
}

const globalInputs: readonly InputRow[] = [
  { input: "bunfig.toml", change: { file: "bunfig.toml" } },
  { input: "bun.lock", change: { file: "bun.lock" } },
  { input: "tsconfig.json", change: { file: "tsconfig.json" } },
  { input: "tsconfig.base.json", change: { file: "tsconfig.base.json" } },
  { input: "globalEnv CI", change: { env: { CI: flipped("CI", "true") } } },
  {
    input: "globalEnv NODE_ENV",
    change: { env: { NODE_ENV: flipped("NODE_ENV", "production") } },
  },
].map((row) => ({ ...row, invalidates: everyTask, global: true as const }));

const repositoryInputs: readonly InputRow[] = [
  {
    input: "source",
    change: { file: "src/cli.ts" },
    invalidates: everyTask,
  },
  {
    input: "tests",
    change: { file: "tests/support/test-folder.ts" },
    invalidates: ["test"],
  },
  {
    input: "turbo.json",
    change: { file: "turbo.json" },
    invalidates: everyTask,
  },
];

const passThroughVariables: readonly string[] = [
  "TMPDIR",
  "TMP",
  "TEMP",
  "STATE_TEST_DIR",
  "TEST_RUN_FOLDER",
  "TEST_RUN_PID",
  "HOME",
];

function withChange<T>(root: string, change: InputChange, run: () => T): T {
  if (!("file" in change)) return run();
  const file = join(root, change.file);
  const before = readFileSync(file, "utf8");
  appendFileSync(file, "\n");
  try {
    return run();
  } finally {
    writeFileSync(file, before);
  }
}

function changeEnvironment(change: InputChange): Record<string, string> {
  return "env" in change ? { ...change.env } : {};
}

function invalidationProblems(
  input: string,
  invalidates: readonly string[],
  before: TaskRows,
  after: TaskRows,
): string[] {
  return [...before.values()]
    .filter((task) => !task.noOp)
    .flatMap((task) => {
      const changed = after.get(task.taskId)?.hash !== task.hash;
      const expected = invalidates.includes(task.taskId);
      if (expected && !changed)
        return [
          `${input}: ${task.taskId} kept hash ${task.hash}${after.get(task.taskId)?.cacheStatus === "HIT" ? " and replays a stale cached result" : ""}`,
        ];
      if (!expected && changed)
        return [`${input}: ${task.taskId} changed hash but does not read it`];
      return [];
    });
}

function declaredProblems(root: string, row: InputRow): string[] {
  if (row.global !== true || !("file" in row.change)) return [];
  const declared = jsonObject(
    JSON.parse(readFileSync(join(root, "turbo.json"), "utf8")),
  ).globalDependencies;
  return Array.isArray(declared) && declared.includes(row.change.file)
    ? []
    : [
        `${row.input}: turbo.json globalDependencies does not name ${row.change.file}, so Turborepo may hash it only by its own default`,
      ];
}

function rowProblems(
  root: string,
  row: InputRow,
  args: readonly string[] = everyTask,
): string[] {
  const before = dryRun(root, args);
  const after = withChange(root, row.change, () =>
    dryRun(root, args, changeEnvironment(row.change)),
  );
  return [
    ...declaredProblems(root, row),
    ...invalidationProblems(row.input, row.invalidates, before, after),
  ];
}

describe("task hashes of a repository with no build script", () => {
  const copyOf = copyForSuite("cache-inputs-");

  test(
    "the template's task graph has the one real task the table names",
    () => {
      const tasks = dryRun(copyOf().root, everyTask);
      expect(
        [...tasks.values()]
          .filter((task) => !task.noOp)
          .map((task) => task.taskId),
      ).toEqual(["test"]);
    },
    processWatchdog(1),
  );

  test.each(
    [...globalInputs, ...repositoryInputs].map(
      (row) => [row.input, row] as const,
    ),
  )(
    "input %s changes the hash of the tasks that read it and no other",
    (_input, row) => {
      expect(rowProblems(copyOf().root, row)).toEqual([]);
    },
    processWatchdog(2),
  );
});

describe("task hashes of a repository with a build script", () => {
  const copyOf = copyForSuite("cache-inputs-build-");

  test(
    "its task graph has the build task and the test task",
    () => {
      const { root } = copyOf();
      addScript(root, "build", "true");
      expect(
        [...dryRun(root, everyTask).values()]
          .filter((task) => !task.noOp)
          .map((task) => task.taskId)
          .toSorted(),
      ).toEqual(["build", "test"]);
    },
    processWatchdog(1),
  );

  test.each(
    [...globalInputs, ...repositoryInputs].map(
      (row) => [row.input, row] as const,
    ),
  )(
    "input %s changes the hash of the tasks that read it and no other",
    (_input, row) => {
      addScript(copyOf().root, "build", "true");
      expect(rowProblems(copyOf().root, row)).toEqual([]);
    },
    processWatchdog(2),
  );
});

describe("task hashes for generated environment values", () => {
  const copyOf = copyForSuite("cache-env-");

  test(
    "generated values of every pass-through variable change no task hash",
    () => {
      const before = dryRun(copyOf().root, everyTask);
      const problems = passThroughVariables.flatMap((name) =>
        [1, 2, 3].flatMap((sample) => {
          const value = `/pass-through-${sample}-${crypto.randomUUID()}`;
          return invalidationProblems(
            `pass-through ${name}=${value}`,
            [],
            before,
            dryRun(copyOf().root, everyTask, { [name]: value }),
          );
        }),
      );
      expect(problems).toEqual([]);
    },
    processWatchdog(3 * passThroughVariables.length + 1),
  );
});

describe("a turbo.json with one input removed fails the input table", () => {
  test(
    "removing the source input, warming the cache and changing a source file is refused",
    () => {
      const copy = templateCopy("faulty-inputs-");
      try {
        rewriteJson(copy.root, "turbo.json", (config) => {
          const tasks = jsonObject(config.tasks);
          return {
            ...config,
            tasks: {
              ...tasks,
              test: {
                ...jsonObject(tasks.test),
                inputs: ["$TURBO_DEFAULT$", "!src/**"],
              },
            },
          };
        });
        addScript(copy.root, "test", "true");
        const args = ["test", "--only"];
        const warm = summarizedRun(copy.root, args);
        expect(warm.tasks.get("test")?.cacheStatus).toBe("MISS");
        expect(
          rowProblems(
            copy.root,
            {
              input: "source",
              change: { file: "src/cli.ts" },
              invalidates: ["test"],
            },
            args,
          ),
        ).toEqual([
          `source: test kept hash ${warm.tasks.get("test")?.hash} and replays a stale cached result`,
        ]);
      } finally {
        rmSync(copy.folder, { recursive: true, force: true });
      }
    },
    processWatchdog(3),
  );
});
