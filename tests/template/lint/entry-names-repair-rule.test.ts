import { expect, test } from "bun:test";
import { entryRuleHits } from "../../support/refusal-entry-fixture.ts";

const sinkImport = 'import { runEntry } from "./refusal-entry.ts";\n';
const kernelImport =
  'import { contractFor, runProcess } from "agent-cli-kernel";\n';
const frontDoor =
  "export async function runFrontDoor(argv) {\n  await run(argv);\n}\n";

const rawEntries = [
  `${sinkImport}if (import.meta.main) {\n  process.exitCode = run(process.cwd());\n}\n`,
  `${sinkImport}if (import.meta.main) process.exitCode = await main(process.argv.slice(2));\n`,
  `${sinkImport}if (import.meta.main) checkMain();\n`,
  `${sinkImport}if (import.meta.main) {\n  await runEntry(refusal, main);\n  process.exitCode = 3;\n}\n`,
  `${sinkImport}if (import.meta.main) await runEntry(refusal, main);\nelse void 0;\n`,
  `${sinkImport}if (import.meta.main) {\n  try {\n    await run();\n  } catch (error) {\n    process.stderr.write(String(error));\n  }\n}\n`,
  "if (import.meta.main) await runEntry(refusal, main);\n",
  "async function runEntry(refusal, main) {\n  await main();\n}\nif (import.meta.main) await runEntry(refusal, main);\n",
  'import { runEntry } from "./entry-helpers.ts";\nif (import.meta.main) await runEntry(refusal, main);\n',
  'import { runProcess as runEntry } from "./refusal-entry.ts";\nif (import.meta.main) await runEntry(refusal, main);\n',
  'if (import.meta.main)\n  await (await import("../shared/entry.ts")).runEntry(refusal, main);\n',
  'import { runProcess } from "./kernel-copy.ts";\nif (import.meta.main) await runProcess(contract)(process.argv.slice(2));\n',
  `${frontDoor}if (import.meta.main) await runFrontDoor(process.argv.slice(2));\n`,
] as const;

const sinkEntries = [
  [
    `${sinkImport}if (import.meta.main) await runEntry(refusal, () => run(process.cwd()));\n`,
    "entry.ts",
  ],
  [
    'import { runEntry } from "../../scripts/refusal-entry.ts";\nif (import.meta.main) {\n  await runEntry(refusal, main);\n}\n',
    "entry.ts",
  ],
  [
    'import { runEntry as refuseOnThrow } from "./refusal-entry.ts";\nif (import.meta.main) await refuseOnThrow(refusal, main);\n',
    "entry.ts",
  ],
  [
    'import * as entry from "./refusal-entry.ts";\nif (import.meta.main) await entry.runEntry(refusal, main);\n',
    "entry.ts",
  ],
  [
    'if (import.meta.main)\n  await (await import("../../scripts/refusal-entry.ts")).runEntry(refusal, main);\n',
    "entry.ts",
  ],
  [
    `${kernelImport}if (import.meta.main) await runProcess(contract)(process.argv.slice(2));\n`,
    "entry.ts",
  ],
  [
    `${frontDoor}if (import.meta.main) await runFrontDoor(process.argv.slice(2));\n`,
    "src/cli.ts",
  ],
] as const;

test.each(rawEntries)(
  "the entry rule refuses an import.meta.main block that is not one call to a refusal entry imported from its module: %p",
  (source) => {
    const found = entryRuleHits(source);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("Repair: ");
    expect(found[0]).toContain("runEntry");
  },
);

test.each(sinkEntries)(
  "the entry rule passes an import.meta.main block that is one call to a refusal entry imported from its module: %p in %s",
  (source, filename) => {
    expect(entryRuleHits(source, filename)).toEqual([]);
  },
);

test.each([
  [
    "scripts/check-thing.ts",
    "with runEntry imported from scripts/refusal-entry.ts,",
  ],
  ["src/tool/tool.ts", "with runEntry imported from scripts/refusal-entry.ts,"],
  [
    "packages/demo/src/tool.ts",
    "with runEntry imported from packages/demo/src/refusal-entry.ts (copy scripts/refusal-entry.ts there if the package has none),",
  ],
] as const)(
  "the entry rule's Repair for %s names the refusal-entry.ts that file can import",
  (filename, named) => {
    const [found] = entryRuleHits(
      "if (import.meta.main) checkMain();\n",
      filename,
    );
    expect(found).toContain(named);
  },
);
