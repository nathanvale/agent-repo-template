import { expect, test } from "bun:test";
import { syntaxLintRuleHits } from "../../support/template-lint.ts";

const RULE_ID = "repository/subject-interface-imports";
const REGISTRY_FILE = "src/front-door-commands.ts";

async function registryHits(code: string) {
  return syntaxLintRuleHits(RULE_ID, REGISTRY_FILE, code);
}

test("allows the command registry to import a Subject command", async () => {
  expect(
    await registryHits(
      'import { tasksRunCommand } from "./tasks/command.ts";\nexport const used = tasksRunCommand;\n',
    ),
  ).toEqual([]);
});

test("negative control A14: refuses the command registry importing a Subject interface", async () => {
  const hits = await registryHits(
    'import { executeTasksRun } from "./tasks/tasks.ts";\nexport const used = executeTasksRun;\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toBe(
    "Command registry src/front-door-commands.ts may import only Subject command ./tasks/command.ts from Subject folder src/tasks/ (got ./tasks/tasks.ts). Repair: import from ./tasks/command.ts (or src/shared/) instead.",
  );
});

test("refuses the command registry importing an internal file from a Subject folder", async () => {
  const hits = await registryHits(
    'import { helper } from "./tasks/helper.ts";\nexport const used = helper;\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toBe(
    "Command registry src/front-door-commands.ts may import only Subject command ./tasks/command.ts from Subject folder src/tasks/ (got ./tasks/helper.ts). Repair: import from ./tasks/command.ts (or src/shared/) instead.",
  );
});

test("refuses the command registry importing a nested command.ts inside a Subject folder", async () => {
  const hits = await registryHits(
    'import { nested } from "./tasks/sub/command.ts";\nexport const used = nested;\n',
  );
  expect(hits).toHaveLength(1);
  expect(hits[0]?.message).toBe(
    "Command registry src/front-door-commands.ts may import only Subject command ./tasks/command.ts from Subject folder src/tasks/ (got ./tasks/sub/command.ts). Repair: import from ./tasks/command.ts (or src/shared/) instead.",
  );
});

test("allows the command registry to import a package outside src/", async () => {
  expect(
    await registryHits(
      'import { createState } from "agent-cli-kernel/addons/state";\nexport const used = createState;\n',
    ),
  ).toEqual([]);
});

test("allows the command registry to import from src/shared/", async () => {
  expect(
    await registryHits(
      'import { pathBoundary } from "./shared/programs.ts";\nexport const used = pathBoundary;\n',
    ),
  ).toEqual([]);
});

test("property: the command registry allows Subject commands and refuses Subject interfaces and internals across subjects", async () => {
  const subjects = ["tasks", "setup", "commits", "planted-faults"];
  const forms = [
    (spec: string) => `import { x } from "${spec}";\nexport const y = x;\n`,
    (spec: string) => `import type { X } from "${spec}";\nexport type Y = X;\n`,
    (spec: string) =>
      `export async function load() { return import("${spec}"); }\n`,
  ];

  for (const subject of subjects) {
    for (const form of forms) {
      expect(await registryHits(form(`./${subject}/command.ts`))).toEqual([]);

      for (const forbidden of [
        `./${subject}/${subject}.ts`,
        `./${subject}/internal.ts`,
        `./${subject}/sub/detail.ts`,
      ]) {
        const hits = await registryHits(form(forbidden));
        expect(hits).toHaveLength(1);
        expect(hits[0]?.message).toBe(
          `Command registry ${REGISTRY_FILE} may import only Subject command ./${subject}/command.ts from Subject folder src/${subject}/ (got ${forbidden}). Repair: import from ./${subject}/command.ts (or src/shared/) instead.`,
        );
      }
    }
  }
});
