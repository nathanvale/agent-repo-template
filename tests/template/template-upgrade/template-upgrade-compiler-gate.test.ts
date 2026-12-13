import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CompilerAsyncModule,
  parseCompilerGateProblemsAsync,
} from "../../../src/template-upgrade/gates/compiler-gate.ts";
import {
  classifyTemplateUpgradeGateFailure,
  classifyTemplateUpgradeGateMatch,
  matchTemplateUpgradeGateFailureAsync,
} from "../../../src/template-upgrade/gates/gates.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();

async function classifyTemplateUpgradeGateFailureAsync(
  options: Parameters<typeof matchTemplateUpgradeGateFailureAsync>[0] &
    Parameters<typeof classifyTemplateUpgradeGateFailure>[0],
): Promise<ReturnType<typeof classifyTemplateUpgradeGateMatch>> {
  const matched = await matchTemplateUpgradeGateFailureAsync(options);
  if (matched === undefined) return undefined;
  return classifyTemplateUpgradeGateMatch(
    matched,
    options.worktree,
    options.predatedProblems,
  );
}

const TSCONFIG_ROWS = [
  {
    path: "tsconfig.base.json",
    ownerLabel: "shared" as const,
    outcome: "take" as const,
  },
];

function writeCompilerProbeWorktree(
  prefix: string,
  sourceText: string,
): string {
  const worktree = folder(prefix);
  writeFileSync(
    join(worktree, "tsconfig.json"),
    `${JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: "ESNext",
          module: "ESNext",
        },
        include: ["src/**/*.ts"],
      },
      null,
      2,
    )}\n`,
  );
  mkdirSync(join(worktree, "src"), { recursive: true });
  writeFileSync(join(worktree, "src/probe.ts"), sourceText);
  return worktree;
}

const TWO_LINE_TS2339_SOURCE = [
  "type Item = { readonly alpha: number } | { readonly beta: string };",
  "export function readMissing(item: Item): unknown {",
  "  return item.alpha;",
  "}",
].join("\n");

const TWO_LINE_TS2339_TEXT_OUTPUT = [
  "src/probe.ts(3,15): error TS2339: Property 'alpha' does not exist on type 'Item'.",
  "  Property 'alpha' does not exist on type '{ readonly beta: string; }'.",
].join("\n");

const PREDATED_TS2339 = [
  {
    gate: "typecheck" as const,
    code: "TS2339",
    path: "src/probe.ts",
    message: "line 3: Property 'alpha' does not exist on type 'Item'.",
  },
];

test(
  "structured path reads real two-line TS2339 diagnostics with file, line, code, message chain, and related information in Repair",
  async () => {
    const worktree = writeCompilerProbeWorktree(
      "compiler-structured-2339-",
      [
        TWO_LINE_TS2339_SOURCE,
        'export const mismatched: { readonly inner: number } = { inner: "text" };',
      ].join("\n"),
    );

    const checkCommandOutput = [
      TWO_LINE_TS2339_TEXT_OUTPUT,
      "src/probe.ts(5,57): error TS2322: Type 'string' is not assignable to type 'number'.",
    ].join("\n");
    const parsed = await parseCompilerGateProblemsAsync({
      output: checkCommandOutput,
      worktree,
      normalizePath: (raw) => raw.replace(`${worktree}/`, ""),
    });
    expect(parsed?.diagnosticPath).toBe("structured");
    const diagnostics = parsed?.structuredDiagnostics;
    expect(diagnostics).toBeDefined();
    if (diagnostics === undefined) throw new Error("expected diagnostics");
    const ts2339 = diagnostics.find((item) => item.code === "TS2339");
    expect(ts2339).toBeDefined();
    expect(ts2339).toMatchObject({
      file: "src/probe.ts",
      line: 3,
      column: 15,
      chain: [
        {
          depth: 1,
          text: "Property 'alpha' does not exist on type '{ readonly beta: string; }'.",
        },
      ],
    });
    expect(ts2339?.text).toContain(
      "Property 'alpha' does not exist on type 'Item'.",
    );

    const ts2322 = diagnostics.find((item) => item.code === "TS2322");
    expect(ts2322?.related.length).toBeGreaterThan(0);

    const result = await classifyTemplateUpgradeGateFailureAsync({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput,
      worktree,
      exitCode: 2,
      timedOut: false,
      signalCode: null,
      predatedProblems: [
        {
          gate: "typecheck",
          code: "TS2339",
          path: "src/probe.ts",
          message: "line 3: Property 'alpha' does not exist on type 'Item'.",
        },
        {
          gate: "typecheck",
          code: "TS2322",
          path: "src/probe.ts",
          message: "line 5: Type 'string' is not assignable to type 'number'.",
        },
      ],
    });

    expect(result).toBeDefined();
    if (result === undefined) throw new Error("expected result");
    expect(result.gate).toBe("typecheck");
    expect(result.diagnosticPath).toBe("structured");
    expect(result.repair).toContain("src/probe.ts(3,15): error TS2339:");
    expect(result.repair).toContain(
      "Property 'alpha' does not exist on type 'Item'.",
    );
    expect(result.repair).toContain(
      "\n  Property 'alpha' does not exist on type '{ readonly beta: string; }'.",
    );
    expect(result.repair).toContain(
      "The expected type comes from property 'inner'",
    );
    const problem2339 = result.problems.find(
      (problem) => problem.code === "TS2339",
    );
    expect(problem2339?.message).toContain(
      "Property 'alpha' does not exist on type '{ readonly beta: string; }'.",
    );
  },
  processWatchdog(4),
);

test(
  "fallback when API module is unavailable gives today's text result and names the text path",
  async () => {
    const worktree = writeCompilerProbeWorktree(
      "compiler-missing-api-",
      TWO_LINE_TS2339_SOURCE,
    );
    const baseline = classifyTemplateUpgradeGateFailure({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput: TWO_LINE_TS2339_TEXT_OUTPUT,
      worktree,
      exitCode: 2,
      timedOut: false,
      signalCode: null,
      predatedProblems: PREDATED_TS2339,
    });
    const fallback = await classifyTemplateUpgradeGateFailureAsync({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput: TWO_LINE_TS2339_TEXT_OUTPUT,
      worktree,
      exitCode: 2,
      timedOut: false,
      signalCode: null,
      predatedProblems: PREDATED_TS2339,
      compilerReader: {
        loadModule: () => Promise.resolve(undefined),
      },
    });

    expect(fallback).toEqual(baseline);
    expect(fallback?.diagnosticPath).toBe("text");
    expect(fallback?.problems).toEqual([
      {
        gate: "typecheck",
        code: "TS2339",
        path: "src/probe.ts",
        message: "line 3: Property 'alpha' does not exist on type 'Item'.",
      },
    ]);
  },
  processWatchdog(2),
);

test(
  "fallback when API throws disposes resources and gives the same result as when unavailable",
  async () => {
    const worktree = writeCompilerProbeWorktree(
      "compiler-throwing-api-",
      TWO_LINE_TS2339_SOURCE,
    );
    const missing = await classifyTemplateUpgradeGateFailureAsync({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput: TWO_LINE_TS2339_TEXT_OUTPUT,
      worktree,
      exitCode: 2,
      timedOut: false,
      signalCode: null,
      predatedProblems: PREDATED_TS2339,
      compilerReader: {
        loadModule: () => Promise.resolve(undefined),
      },
    });

    let snapshotDisposed = false;
    let clientClosed = false;
    const throwingModule: CompilerAsyncModule = {
      API: class {
        createSnapshot() {
          return Promise.resolve({
            getProjects: () => [
              {
                program: {
                  getConfigFileParsingDiagnostics: () => Promise.resolve([]),
                  getSyntacticDiagnostics: () => Promise.resolve([]),
                  getBindDiagnostics: () => Promise.resolve([]),
                  getSemanticDiagnostics: () =>
                    Promise.reject(new Error("compiler transport failed")),
                  getGlobalDiagnostics: () => Promise.resolve([]),
                  getProgramDiagnostics: () => Promise.resolve([]),
                },
              },
            ],
            dispose: () => {
              snapshotDisposed = true;
              return Promise.resolve();
            },
          });
        }
        close() {
          clientClosed = true;
          return Promise.resolve();
        }
      },
    };

    const throwing = await classifyTemplateUpgradeGateFailureAsync({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput: TWO_LINE_TS2339_TEXT_OUTPUT,
      worktree,
      exitCode: 2,
      timedOut: false,
      signalCode: null,
      predatedProblems: PREDATED_TS2339,
      compilerReader: {
        loadModule: () => Promise.resolve(throwingModule),
      },
    });

    expect(throwing).toEqual(missing);
    expect(throwing?.diagnosticPath).toBe("text");
    expect(snapshotDisposed).toBe(true);
    expect(clientClosed).toBe(true);
  },
  processWatchdog(2),
);

test(
  "stalled API call falls back to the text path within the timeout bound",
  async () => {
    const worktree = writeCompilerProbeWorktree(
      "compiler-stalled-api-",
      TWO_LINE_TS2339_SOURCE,
    );
    let clientClosed = false;
    const stalledModule: CompilerAsyncModule = {
      API: class {
        createSnapshot() {
          return new Promise<never>(() => {});
        }
        close() {
          clientClosed = true;
          return Promise.resolve();
        }
      },
    };

    const started = performance.now();
    const result = await classifyTemplateUpgradeGateFailureAsync({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput: TWO_LINE_TS2339_TEXT_OUTPUT,
      worktree,
      exitCode: 2,
      timedOut: false,
      signalCode: null,
      predatedProblems: PREDATED_TS2339,
      compilerReader: {
        loadModule: () => Promise.resolve(stalledModule),
        timeoutMilliseconds: 50,
      },
    });
    const elapsed = performance.now() - started;

    expect(result?.diagnosticPath).toBe("text");
    expect(result?.problems[0]).toMatchObject({ code: "TS2339" });
    expect(elapsed).toBeLessThan(2_000);
    expect(clientClosed).toBe(true);
  },
  processWatchdog(2),
);

test(
  "structured path runs when tsc output does not match the text error pattern",
  async () => {
    const worktree = writeCompilerProbeWorktree(
      "compiler-structured-pretty-",
      TWO_LINE_TS2339_SOURCE,
    );
    const prettyOutput = [
      "\u001b[96msrc/probe.ts\u001b[0m:\u001b[93m3\u001b[0m:\u001b[93m15\u001b[0m - \u001b[91merror\u001b[0m\u001b[90m TS2339: \u001b[0mProperty 'alpha' does not exist on type 'Item'.",
      'error: script "typecheck" exited with code 2',
    ].join("\n");

    const result = await classifyTemplateUpgradeGateFailureAsync({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput: prettyOutput,
      worktree,
      exitCode: 2,
      timedOut: false,
      signalCode: null,
      predatedProblems: PREDATED_TS2339,
    });

    expect(result).toBeDefined();
    expect(result?.gate).toBe("typecheck");
    expect(result?.diagnosticPath).toBe("structured");
    expect(result?.problems[0]).toMatchObject({ code: "TS2339" });
    expect(result?.problems[0]?.path).toBe("src/probe.ts");
    expect(result?.repair).toContain(
      "\n  Property 'alpha' does not exist on type '{ readonly beta: string; }'.",
    );

    const scriptOnlyOutput = [
      "$ tsc --noEmit -p tsconfig.json",
      "diagnostic format changed",
      'error: script "typecheck" exited with code 2',
    ].join("\n");
    const scriptOnlyResult = await classifyTemplateUpgradeGateFailureAsync({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput: scriptOnlyOutput,
      worktree,
      exitCode: 2,
      timedOut: false,
      signalCode: null,
      predatedProblems: PREDATED_TS2339,
    });

    expect(scriptOnlyResult).toBeDefined();
    expect(scriptOnlyResult?.diagnosticPath).toBe("structured");
    expect(scriptOnlyResult?.problems[0]).toMatchObject({ code: "TS2339" });
  },
  processWatchdog(4),
);

test(
  "non-typecheck check output skips the compiler API and returns undefined",
  async () => {
    const worktree = writeCompilerProbeWorktree(
      "compiler-non-typecheck-",
      TWO_LINE_TS2339_SOURCE,
    );
    let loaderCalled = false;
    const result = await classifyTemplateUpgradeGateFailureAsync({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput:
        'src/probe.ts\n  1:1  error  Unexpected var  no-var\n\n✖ 1 problem (1 error, 0 warnings)\nerror: script "lint" exited with code 1\n',
      worktree,
      exitCode: 1,
      timedOut: false,
      signalCode: null,
      predatedProblems: [
        {
          gate: "typecheck",
          code: "TS2339",
          path: "src/probe.ts",
          message: "line 3: Property 'alpha' does not exist on type 'Item'.",
        },
      ],
      compilerReader: {
        loadModule: () => {
          loaderCalled = true;
          return Promise.resolve(undefined);
        },
      },
    });

    expect(result).toBeUndefined();
    expect(loaderCalled).toBe(false);
  },
  processWatchdog(2),
);

test(
  "structured diagnostics that diverge from tsc text output fall back to the text path",
  async () => {
    const extraErrorWorktree = writeCompilerProbeWorktree(
      "compiler-divergent-extra-",
      [
        TWO_LINE_TS2339_SOURCE,
        'export const mismatched: { readonly inner: number } = { inner: "text" };',
      ].join("\n"),
    );
    const predatedTs2339 = [
      {
        gate: "typecheck" as const,
        code: "TS2339",
        path: "src/probe.ts",
        message: "line 3: Property 'alpha' does not exist on type 'Item'.",
      },
    ];

    const extraErrorResult = await classifyTemplateUpgradeGateFailureAsync({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput: TWO_LINE_TS2339_TEXT_OUTPUT,
      worktree: extraErrorWorktree,
      exitCode: 2,
      timedOut: false,
      signalCode: null,
      predatedProblems: predatedTs2339,
    });

    expect(extraErrorResult).toBeDefined();
    expect(extraErrorResult?.diagnosticPath).toBe("text");
    expect(extraErrorResult?.problems).toEqual([
      {
        gate: "typecheck",
        code: "TS2339",
        path: "src/probe.ts",
        message: "line 3: Property 'alpha' does not exist on type 'Item'.",
      },
    ]);

    const omittedErrorWorktree = writeCompilerProbeWorktree(
      "compiler-divergent-omitted-",
      TWO_LINE_TS2339_SOURCE,
    );
    const omittedErrorResult = await classifyTemplateUpgradeGateFailureAsync({
      rows: TSCONFIG_ROWS,
      dependencyChanges: [],
      checkCommandOutput: [
        TWO_LINE_TS2339_TEXT_OUTPUT,
        "src/probe.ts(5,57): error TS2322: Type 'string' is not assignable to type 'number'.",
      ].join("\n"),
      worktree: omittedErrorWorktree,
      exitCode: 2,
      timedOut: false,
      signalCode: null,
      predatedProblems: predatedTs2339,
    });

    expect(omittedErrorResult).toBeUndefined();
  },
  processWatchdog(4),
);
