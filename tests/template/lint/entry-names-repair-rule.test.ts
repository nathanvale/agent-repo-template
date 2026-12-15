import { expect, test } from "bun:test";
import { entryRuleHits } from "../../support/refusal-entry-fixture.ts";

const rawEntries = [
  "if (import.meta.main) {\n  process.exitCode = run(process.cwd());\n}\n",
  "if (import.meta.main) process.exitCode = await main(process.argv.slice(2));\n",
  "if (import.meta.main) checkMain();\n",
  "if (import.meta.main) {\n  await runEntry(refusal, main);\n  process.exitCode = 3;\n}\n",
  "if (import.meta.main) await runEntry(refusal, main);\nelse void 0;\n",
  "if (import.meta.main) {\n  try {\n    await run();\n  } catch (error) {\n    process.stderr.write(String(error));\n  }\n}\n",
] as const;

const sinkEntries = [
  "if (import.meta.main) await runEntry(refusal, () => run(process.cwd()));\n",
  "if (import.meta.main) {\n  await runEntry(refusal, main);\n}\n",
  "if (import.meta.main) await runFrontDoor(process.argv.slice(2));\n",
  "if (import.meta.main) await runProcess(contract)(process.argv.slice(2));\n",
  'if (import.meta.main)\n  await (await import("../shared/entry.ts")).runEntry(refusal, main);\n',
] as const;

test.each(rawEntries)(
  "the entry rule refuses an import.meta.main block that is not one call to a refusal entry: %p",
  (source) => {
    const found = entryRuleHits(source);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("Repair: ");
    expect(found[0]).toContain("runEntry");
  },
);

test.each(sinkEntries)(
  "the entry rule passes an import.meta.main block that is one call to a refusal entry: %p",
  (source) => {
    expect(entryRuleHits(source)).toEqual([]);
  },
);
