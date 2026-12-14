import { expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ROOT,
  bootstrapCliFixture,
  invokeIn,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";
import { messages } from "../../support/template-lint.ts";

const temporaryRoot = bootstrapCliFixture();
const folder = ownedFolders();

const nonExhaustiveSwitch = `type Mode = "a" | "b";
export function pick(mode: Mode): number {
  switch (mode) {
    case "a":
      return 1;
  }
}
`;

const nonExhaustiveSwitchWithDefault = `type Mode = "a" | "b";
export function pick(mode: Mode): number {
  switch (mode) {
    case "a":
      return 1;
    default:
      return 0;
  }
}
`;

const exhaustiveSwitch = `type Mode = "a" | "b";
export function pick(mode: Mode): number {
  switch (mode) {
    case "a":
      return 1;
    case "b":
      return 2;
  }
}
`;

const erasableCases: readonly {
  readonly name: string;
  readonly code: string;
  readonly valid: boolean;
}[] = [
  {
    name: "enum",
    code: `export enum Color { Red = "red" }\n`,
    valid: false,
  },
  {
    name: "namespace",
    code: `export namespace Box { export const value = 1; }\n`,
    valid: false,
  },
  {
    name: "constructor parameter property",
    code: `export class Holder { constructor(readonly value: number) {} }\n`,
    valid: false,
  },
  {
    name: "as const union",
    code: `export const colors = ["red", "blue"] as const;\nexport type Color = (typeof colors)[number];\n`,
    valid: true,
  },
];

async function typecheckSnippet(
  baseConfigPath: string,
  code: string,
): Promise<{ readonly exit: number; readonly output: string }> {
  const dir = folder("erasable-syntax-");
  writeFileSync(
    join(dir, "tsconfig.json"),
    `${JSON.stringify(
      {
        extends: baseConfigPath,
        compilerOptions: {
          typeRoots: [join(ROOT, "node_modules/@types")],
        },
        include: ["case.ts"],
      },
      null,
      2,
    )}\n`,
  );
  writeFileSync(join(dir, "case.ts"), code);
  const run = await spawnBounded(
    [
      join(ROOT, "node_modules/.bin/tsc"),
      "--noEmit",
      "-p",
      join(dir, "tsconfig.json"),
    ],
    { cwd: dir, env: { ...process.env }, boundMilliseconds: 20_000 },
  );
  return { exit: run.exit, output: `${run.stderr}${run.stdout}` };
}

async function bootstrapGuardrailRepo(name: string): Promise<string> {
  const destination = join(temporaryRoot(), name);
  const bootstrapped = await invokeIn(ROOT, process.env, [
    "--destination",
    destination,
    "--source-packet",
    `https://example.test/packets/${name}.md`,
    "--json",
  ]);
  expect(
    { exitCode: bootstrapped.exitCode, stderr: bootstrapped.stderr },
    bootstrapped.stderr,
  ).toEqual({ exitCode: 0, stderr: "" });
  return destination;
}

test("switch-exhaustiveness-check refuses a non-exhaustive union switch and admits an exhaustive switch in the template", async () => {
  for (const snippet of [nonExhaustiveSwitch, nonExhaustiveSwitchWithDefault]) {
    const refused = (await messages("src/doctor/doctor.ts", snippet))
      .filter(
        ({ ruleId }) =>
          ruleId === "@typescript-eslint/switch-exhaustiveness-check",
      )
      .map(({ ruleId }) => ruleId);
    expect(refused).toEqual(["@typescript-eslint/switch-exhaustiveness-check"]);
  }

  const admitted = (await messages("src/doctor/doctor.ts", exhaustiveSwitch))
    .filter(
      ({ ruleId }) =>
        ruleId === "@typescript-eslint/switch-exhaustiveness-check",
    )
    .map(({ ruleId }) => ruleId);
  expect(admitted).toEqual([]);
});

test(
  "erasableSyntaxOnly refuses enum, namespace, and constructor parameter properties and admits as const unions in the template",
  async () => {
    const baseConfig = join(ROOT, "tsconfig.base.json");
    for (const item of erasableCases) {
      const checked = await typecheckSnippet(baseConfig, item.code);
      if (item.valid) {
        expect(checked.exit, `${item.name}: ${checked.output}`).toBe(0);
      } else {
        expect(checked.exit, `${item.name}: ${checked.output}`).not.toBe(0);
        expect(checked.output, item.name).toContain("TS1294");
      }
    }
  },
  processWatchdog(5),
);

test(
  "a generated repository enforces erasableSyntaxOnly in tsconfig.base.json",
  async () => {
    const destination = await bootstrapGuardrailRepo("guardrails-erasable");
    const generatedBaseConfig = join(destination, "tsconfig.base.json");
    for (const item of erasableCases) {
      const checked = await typecheckSnippet(generatedBaseConfig, item.code);
      if (item.valid) {
        expect(checked.exit, `${item.name}: ${checked.output}`).toBe(0);
      } else {
        expect(checked.exit, `${item.name}: ${checked.output}`).not.toBe(0);
        expect(checked.output, item.name).toContain("TS1294");
      }
    }
  },
  processWatchdog(6),
);

test(
  "a generated repository enforces switch-exhaustiveness-check with considerDefaultExhaustiveForUnions off",
  async () => {
    const destination = await bootstrapGuardrailRepo("guardrails-switch");
    const installed = await runIn(
      destination,
      ["install", "--frozen-lockfile"],
      {},
      60_000,
    );
    expect(installed.exitCode, `${installed.stderr}${installed.stdout}`).toBe(
      0,
    );

    const probeScript = join(destination, "scripts", "switch-probe.ts");
    try {
      for (const snippet of [
        nonExhaustiveSwitch,
        nonExhaustiveSwitchWithDefault,
      ]) {
        writeFileSync(probeScript, snippet);
        const refused = await runIn(
          destination,
          ["x", "eslint", "--max-warnings", "0", "scripts/switch-probe.ts"],
          {},
          30_000,
        );
        expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).not.toBe(
          0,
        );
        expect(`${refused.stderr}${refused.stdout}`).toContain(
          "@typescript-eslint/switch-exhaustiveness-check",
        );
      }

      writeFileSync(probeScript, exhaustiveSwitch);
      const admitted = await runIn(
        destination,
        ["x", "eslint", "--max-warnings", "0", "scripts/switch-probe.ts"],
        {},
        30_000,
      );
      expect(admitted.exitCode, `${admitted.stderr}${admitted.stdout}`).toBe(0);
    } finally {
      rmSync(probeScript, { force: true });
    }
  },
  processWatchdog(10),
);
