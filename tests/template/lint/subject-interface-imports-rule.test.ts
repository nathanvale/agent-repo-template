import { expect, test } from "bun:test";
import { syntaxLintRuleHits } from "../../support/template-lint.ts";

const RULE_ID = "repository/subject-interface-imports";

async function ruleHits(filePath: string, code: string) {
  return syntaxLintRuleHits(RULE_ID, filePath, code);
}

test("allows an importer inside a Subject folder to import internal and nested files", async () => {
  expect(
    await ruleHits(
      "src/alpha/worker.ts",
      [
        'import { helper } from "./helper.ts";',
        'import { nested } from "./sub/detail.ts";',
        "export const value = [helper, nested];",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("allows cross-folder import of a Subject interface", async () => {
  expect(
    await ruleHits(
      "src/beta/consumer.ts",
      'import { alpha } from "../alpha/alpha.ts";\nexport const used = alpha;\n',
    ),
  ).toEqual([]);
});

test("allows cross-folder import of a Subject command", async () => {
  expect(
    await ruleHits(
      "src/beta/consumer.ts",
      'import { alphaCommand } from "../alpha/command.ts";\nexport const used = alphaCommand;\n',
    ),
  ).toEqual([]);
});

test("allows cross-folder import of a listed shipped file", async () => {
  expect(
    await ruleHits(
      "src/beta/consumer.ts",
      [
        'import { labelRepair } from "../commits/labels.ts";',
        'import { HOSTED_CHECK_WORKFLOW_FILE } from "../repository-settings/workflow-checks.ts";',
        "export const used = [labelRepair, HOSTED_CHECK_WORKFLOW_FILE];",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("allows cross-folder import of src/shared", async () => {
  expect(
    await ruleHits(
      "src/beta/consumer.ts",
      'import { cliCauses } from "../shared/causes.ts";\nexport const used = cliCauses;\n',
    ),
  ).toEqual([]);
});

test("refuses cross-folder static import of an internal file naming its Subject interface", async () => {
  const hits = await ruleHits(
    "src/beta/consumer.ts",
    'import { internal } from "../alpha/internal.ts";\nexport const used = internal;\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("../alpha/internal.ts");
  expect(hits[0]?.message).toContain("src/alpha/alpha.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("refuses cross-folder import type of an internal file", async () => {
  const hits = await ruleHits(
    "src/beta/consumer.ts",
    'import type { InternalType } from "../alpha/internal.ts";\nexport type Used = InternalType;\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("src/alpha/alpha.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("refuses cross-folder dynamic import() of an internal file", async () => {
  const hits = await ruleHits(
    "src/beta/consumer.ts",
    'export async function load() {\n  return import("../alpha/internal.ts");\n}\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("src/alpha/alpha.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("refuses cross-folder export from and export * from an internal file", async () => {
  const namedHits = await ruleHits(
    "src/beta/consumer.ts",
    'export { internal } from "../alpha/internal.ts";\n',
  );
  expect(namedHits).toHaveLength(1);
  expect(namedHits[0]?.message).toContain("src/alpha/alpha.ts");

  const allHits = await ruleHits(
    "src/beta/consumer.ts",
    'export * from "../alpha/internal.ts";\n',
  );
  expect(allHits).toHaveLength(1);
  expect(allHits[0]?.message).toContain("src/alpha/alpha.ts");
});

test("refuses cross-folder import of a nested src/<subject>/sub/x.ts file", async () => {
  const hits = await ruleHits(
    "src/beta/consumer.ts",
    'import { detail } from "../alpha/sub/detail.ts";\nexport const used = detail;\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("src/alpha/alpha.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("negative control A2: a test importing src/planted-faults/verdict.ts from tests/ fails lint", async () => {
  const hits = await ruleHits(
    "tests/template/lint/probe-reach-through.test.ts",
    'import { verdict } from "../../../src/planted-faults/verdict.ts";\nexport const used = verdict;\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("src/planted-faults/planted-faults.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("allows a Subject command to import agent-cli-kernel, src/shared and its own Subject interface", async () => {
  expect(
    await ruleHits(
      "src/pending/command.ts",
      [
        'import { command } from "agent-cli-kernel";',
        'import type { stateAddon } from "agent-cli-kernel/addons/state";',
        'import { cliCauses } from "../shared/causes.ts";',
        'import { readPending } from "./pending.ts";',
        "export const used = [command, cliCauses, readPending];",
        "export type Addon = typeof stateAddon;",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("negative control A12: src/pending/command.ts importing ./rows.ts fails lint naming ./pending.ts", async () => {
  const hits = await ruleHits(
    "src/pending/command.ts",
    'import { rows } from "./rows.ts";\nexport const used = rows;\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("./pending.ts");
  expect(hits[0]?.message).toContain("./rows.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("refuses a Subject command importing another Subject interface or an external module", async () => {
  const otherSubject = await ruleHits(
    "src/pending/command.ts",
    'import { commits } from "../commits/commits.ts";\nexport const used = commits;\n',
  );
  expect(otherSubject).toHaveLength(1);
  expect(otherSubject[0]?.message).toContain("./pending.ts");

  const nodeBuiltin = await ruleHits(
    "src/pending/command.ts",
    'import { readFileSync } from "node:fs";\nexport const used = readFileSync;\n',
  );
  expect(nodeBuiltin).toHaveLength(1);
  expect(nodeBuiltin[0]?.message).toContain("./pending.ts");
});

test("allows kernel command() and changing() declarations in command.ts and the Front door registry", async () => {
  const declaration =
    'import { changing, command } from "agent-cli-kernel";\nexport const a = command({});\nexport const b = changing({});\n';
  expect(await ruleHits("src/pending/command.ts", declaration)).toEqual([]);
  expect(await ruleHits("src/front-door-commands.ts", declaration)).toEqual([]);
});

test("negative control A13: a command({...}) call in src/pending/pending.ts fails lint", async () => {
  const hits = await ruleHits(
    "src/pending/pending.ts",
    'import { command } from "agent-cli-kernel";\nexport const x = command({});\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("command(...)");
  expect(hits[0]?.message).toContain("src/pending/pending.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("negative control A13: a command({...}) call in src/cli.ts fails lint", async () => {
  const hits = await ruleHits(
    "src/cli.ts",
    'import { command } from "agent-cli-kernel";\nexport const x = command({});\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toBe(
    "Kernel command(...) declaration in src/cli.ts belongs in a Subject command file. Repair: move this command declaration into src/<subject>/command.ts and import only its Subject interface there.",
  );

  const dynamicHits = await ruleHits(
    "src/cli.ts",
    'async function run() { const kernel = await import("agent-cli-kernel"); const { command } = kernel; return command({}); }\nexport { run };\n',
  );
  expect(dynamicHits).toHaveLength(1);
  expect(dynamicHits[0]?.message).toBe(
    "Kernel command(...) declaration in src/cli.ts belongs in a Subject command file. Repair: move this command declaration into src/<subject>/command.ts and import only its Subject interface there.",
  );
});

test("refuses changing(), aliased and namespace kernel command declarations outside command.ts", async () => {
  const changingHits = await ruleHits(
    "src/pending/pending.ts",
    'import { changing } from "agent-cli-kernel";\nexport const x = changing({});\n',
  );
  expect(changingHits).toHaveLength(1);
  expect(changingHits[0]?.message).toContain("changing(...)");

  const aliasedHits = await ruleHits(
    "src/pending/pending.ts",
    'import { command as declareCommand } from "agent-cli-kernel";\nexport const x = declareCommand({});\n',
  );
  expect(aliasedHits).toHaveLength(1);
  expect(aliasedHits[0]?.message).toContain("declareCommand(...)");

  const namespaceHits = await ruleHits(
    "src/pending/pending.ts",
    'import * as kernel from "agent-cli-kernel";\nexport const x = kernel.command({});\n',
  );
  expect(namespaceHits).toHaveLength(1);
  expect(namespaceHits[0]?.message).toContain("command(...)");

  expect(
    await ruleHits(
      "src/pending/pending.ts",
      "function command() { return 1; }\nexport const x = command();\n",
    ),
  ).toEqual([]);
});

test("refuses a command() call through a dynamically imported agent-cli-kernel namespace", async () => {
  const hits = await ruleHits(
    "src/pending/pending.ts",
    'export async function run() { const kernel = await import("agent-cli-kernel"); return kernel.command({}); }\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain(
    "Kernel command(...) declaration in src/pending/pending.ts",
  );
});

test("allows an unrelated destructured command() call in a file that dynamically imports agent-cli-kernel", async () => {
  expect(
    await ruleHits(
      "src/pending/pending.ts",
      [
        "export async function run(options: { command: () => number }) {",
        '  const kernel = await import("agent-cli-kernel");',
        "  const { command } = options;",
        "  return [kernel, command()];",
        "}",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("allows a parameter named command() that shadows a static agent-cli-kernel import", async () => {
  expect(
    await ruleHits(
      "src/pending/pending.ts",
      [
        'import { command } from "agent-cli-kernel";',
        "export const imported = command;",
        "export function run(command: (arg: Record<string, never>) => unknown) {",
        "  return command({});",
        "}",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("allows a block-scoped command() binding beside an outer agent-cli-kernel import", async () => {
  expect(
    await ruleHits(
      "src/pending/pending.ts",
      [
        'import { command } from "agent-cli-kernel";',
        "export const imported = command;",
        "{",
        "  const command = () => 1;",
        "  command();",
        "}",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("allows a shadowed namespace parameter calling command() beside an outer agent-cli-kernel namespace import", async () => {
  expect(
    await ruleHits(
      "src/pending/pending.ts",
      [
        'import * as kernel from "agent-cli-kernel";',
        "export const imported = kernel;",
        "export function run(kernel: { command: (arg: Record<string, never>) => unknown }) {",
        "  return kernel.command({});",
        "}",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("refuses direct dynamic destructuring of await import('agent-cli-kernel') outside command.ts", async () => {
  const hits = await ruleHits(
    "src/pending/pending.ts",
    'export async function run() { const { command } = await import("agent-cli-kernel"); return command({}); }\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("command(...)");
  expect(hits[0]?.message).toContain("src/pending/pending.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("refuses nested Promise.all dynamic kernel destructuring (src/cli.ts style) outside command.ts", async () => {
  const hits = await ruleHits(
    "src/pending/pending.ts",
    [
      "async function loadKernel() {",
      '  const [kernel] = await Promise.all([import("agent-cli-kernel")]);',
      "  return { kernel };",
      "}",
      "export async function run() {",
      "  const loaded = await loadKernel();",
      "  const { kernel: { command } } = loaded;",
      "  return command({});",
      "}",
    ].join("\n"),
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("command(...)");
  expect(hits[0]?.message).toContain("src/pending/pending.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("refuses export * from inside a Subject interface file", async () => {
  const hits = await ruleHits(
    "src/pending/pending.ts",
    'export * from "./rows.ts";\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("src/pending/pending.ts");
  expect(hits[0]?.message).toContain("./rows.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("refuses export { x } from inside a Subject interface file", async () => {
  const hits = await ruleHits(
    "src/pending/pending.ts",
    'export { rows } from "./rows.ts";\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toContain("src/pending/pending.ts");
  expect(hits[0]?.message).toContain("./rows.ts");
  expect(hits[0]?.message).toContain("Repair:");
});

test("allows plain export function and export const in a Subject interface file", async () => {
  expect(
    await ruleHits(
      "src/pending/pending.ts",
      [
        'import { rows } from "./rows.ts";',
        "export const pendingLimit = 5;",
        "export function readPending() {",
        "  return rows;",
        "}",
      ].join("\n"),
    ),
  ).toEqual([]);
});

test("property: every generated cross-folder reach-through across syntax forms fails naming the Subject interface", async () => {
  const subjects = ["alpha", "commits", "planted-faults", "stop-hook"];
  const internals = ["helper.ts", "sub/detail.ts"];
  const forms = [
    (spec: string) => `import { x } from "${spec}";\nexport const y = x;\n`,
    (spec: string) => `import type { X } from "${spec}";\nexport type Y = X;\n`,
    (spec: string) =>
      `export async function f() { return import("${spec}"); }\n`,
    (spec: string) => `export { x } from "${spec}";\n`,
    (spec: string) => `export * from "${spec}";\n`,
  ];

  for (const subject of subjects) {
    for (const internal of internals) {
      for (const form of forms) {
        const fromSrc = await ruleHits(
          "src/other/consumer.ts",
          form(`../${subject}/${internal}`),
        );
        expect(fromSrc).toHaveLength(1);
        expect(fromSrc[0]?.message).toContain(`src/${subject}/${subject}.ts`);
        expect(fromSrc[0]?.message).toContain("Repair:");

        const fromTest = await ruleHits(
          "tests/template/lint/generated-probe.test.ts",
          form(`../../../src/${subject}/${internal}`),
        );
        expect(fromTest).toHaveLength(1);
        expect(fromTest[0]?.message).toContain(`src/${subject}/${subject}.ts`);
        expect(fromTest[0]?.message).toContain("Repair:");
      }
    }
  }
});
