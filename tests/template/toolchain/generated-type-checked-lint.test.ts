import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { ESLint } from "eslint";
import { invoke, requireSuccess } from "../../support/bootstrap-cli-fixture.ts";
import { linkTemplatePackagesAndKernel } from "../../support/kernel-sibling.ts";
import { processWatchdog } from "../../support/process.ts";
import { testFolder } from "../../support/test-folder.ts";

const generationTimeout = processWatchdog(5);
const folder = testFolder("generated-type-checked-lint-");

afterAll(() => {
  rmSync(folder, { recursive: true });
});

const CLEAN = `type Step = "start" | "stop";

export function stepLabel(step: Step): string {
  switch (step) {
    case "start":
      return "started";
    case "stop":
      return "stopped";
  }
}

export async function runOnce(
  write: (text: string) => Promise<void>,
): Promise<void> {
  await write(stepLabel("start"));
  await write(stepLabel("stop"));
  process.exitCode = 0;
}
`;

function planted(from: string, to: string): string {
  if (CLEAN.split(from).length !== 2)
    throw new Error(`The clean file holds ${from} other than once.`);
  return CLEAN.replace(from, to);
}

const TYPE_CHECKED_CASES: readonly (readonly [
  path: string,
  code: string,
  rules: string[],
])[] = [
  ["examples/clean/clean.ts", CLEAN, []],
  [
    "examples/floating-promise/floating-promise.ts",
    planted('  await write(stepLabel("stop"));', '  write(stepLabel("stop"));'),
    ["@typescript-eslint/no-floating-promises"],
  ],
  [
    "examples/type-assertion/type-assertion.ts",
    planted(
      'stepLabel("start")',
      'stepLabel(JSON.parse("\\"start\\"") as Step)',
    ),
    ["@typescript-eslint/consistent-type-assertions"],
  ],
  [
    "examples/missing-case/missing-case.ts",
    planted('    case "stop":\n', "    default:\n"),
    ["@typescript-eslint/switch-exhaustiveness-check"],
  ],
  [
    "examples/process-exit/process-exit.ts",
    planted("process.exitCode = 0;", "process.exit(0);"),
    ["no-restricted-syntax"],
  ],
];

async function generated(
  name: string,
  ...options: readonly string[]
): Promise<string> {
  const destination = join(folder, name);
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/spec",
      ...options,
      "--json",
    ),
    `bootstrap ${name}`,
  );
  linkTemplatePackagesAndKernel(destination);
  return destination;
}

function byPath([a]: [string, string[]], [b]: [string, string[]]): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

async function typeCheckedVerdicts(
  root: string,
): Promise<Record<string, string[]>> {
  for (const [path, code] of TYPE_CHECKED_CASES) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), code);
  }
  const results = await new ESLint({ cwd: root }).lintFiles(["examples"]);
  return Object.fromEntries(
    results
      .map(({ filePath, messages }): [string, string[]] => [
        relative(root, filePath),
        messages.map(
          ({ ruleId, message }) => ruleId ?? `parse error: ${message}`,
        ),
      ])
      .toSorted(byPath),
  );
}

const EXPECTED = Object.fromEntries(
  TYPE_CHECKED_CASES.map(([path, , rules]): [string, string[]] => [
    path,
    rules,
  ]).toSorted(byPath),
);

test.each([
  ["a one-package repository", "one-package", []],
  [
    "a Workspace repository",
    "workspace",
    ["--front-door-package", "packages/demo"],
  ],
] as const)(
  "%s Bootstrap generates lints a clean example under examples/ clean and refuses a floating promise, an as cast, a switch missing a union case and process.exit, each by its rule",
  async (_, name, options) => {
    expect(
      await typeCheckedVerdicts(await generated(name, ...options)),
    ).toEqual(EXPECTED);
  },
  generationTimeout,
);
