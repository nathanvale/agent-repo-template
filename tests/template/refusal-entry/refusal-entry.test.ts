import { afterAll, expect, test } from "bun:test";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type RefusalLine,
  refusalDocsUrl,
  refusalLine as buildRefusalLine,
  refusalOf,
} from "../../../generated-repository/scripts/refusal-entry.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  entryRuleHits,
  refusalLine,
  runFromDeletedFolder,
} from "../../support/refusal-entry-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const root = join(import.meta.dir, "../../..");
const shipped = join(root, "generated-repository/scripts");
const checkFallow = join(shipped, "check-fallow.ts");
const entryModule = join(shipped, "refusal-entry.ts");
const folders: string[] = [];

afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true });
});

function ownFolder(prefix: string): string {
  const folder = testFolder(prefix);
  folders.push(folder);
  return folder;
}

const rawCheckFallowEntry = `if (import.meta.main) {
  const run = await runFallow(process.cwd(), process.env);
  if (run.code !== 0) await Bun.write(Bun.stdout, run.report);
  process.exitCode = run.code;
}
`;

function rawCheckFallow(): string {
  const folder = ownFolder("refusal-entry-raw-");
  const text = readFileSync(checkFallow, "utf8");
  const entry = text.indexOf("if (import.meta.main)");
  expect(entry).toBeGreaterThan(0);
  copyFileSync(entryModule, join(folder, "refusal-entry.ts"));
  const raw = join(folder, "check-fallow.ts");
  writeFileSync(raw, `${text.slice(0, entry)}${rawCheckFallowEntry}`);
  return raw;
}

const probeDocs = refusalDocsUrl({ page: "check-fallow" });
const namesDocs = refusalDocsUrl({ page: "check-names" });

test("refusalOf names the check, the cause, the entry's Repair and its docs link", () => {
  expect(
    String(
      refusalOf(new Error("the report pipe closed"), {
        check: "quality:fallow",
        repair: "run bun run quality:fallow again.",
        docs: probeDocs,
      }),
    ),
  ).toBe(
    `quality:fallow: the report pipe closed. Repair: run bun run quality:fallow again. (${probeDocs})`,
  );
});

test("refusalOf keeps the Repair a cause already names, adds the docs link, and never names the check twice", () => {
  const refusal = {
    check: "names",
    repair: "the entry's own repair.",
    docs: namesDocs,
  };
  expect(String(refusalOf(new Error("x broke. Repair: do y."), refusal))).toBe(
    `names: x broke. Repair: do y. (${namesDocs})`,
  );
  expect(String(refusalOf(new Error("names: x broke"), refusal))).toBe(
    `names: x broke. Repair: the entry's own repair. (${namesDocs})`,
  );
});

test("refusalOf with causeWithRepair as-is prints a cause that names its Repair as it is with the docs link, and still names the check on one that does not", () => {
  const refusal = {
    check: "check:names",
    repair: "rerun the names check.",
    docs: namesDocs,
    causeWithRepair: "as-is",
  } as const;
  expect(String(refusalOf(new Error("x broke. Repair: do y."), refusal))).toBe(
    `x broke. Repair: do y. (${namesDocs})`,
  );
  expect(String(refusalOf(new Error("x broke"), refusal))).toBe(
    `check:names: x broke. Repair: rerun the names check. (${namesDocs})`,
  );
});

test("refusalOf gives a cause to a thrown value with no message", () => {
  expect(
    String(
      refusalOf(new Error(""), {
        check: "c",
        repair: "rerun c.",
        docs: probeDocs,
      }),
    ),
  ).toBe(`c: it failed and gave no message. Repair: rerun c. (${probeDocs})`);
  expect(
    String(
      refusalOf("a string", {
        check: "c",
        repair: "rerun c.",
        docs: probeDocs,
      }),
    ),
  ).toBe(`c: a string. Repair: rerun c. (${probeDocs})`);
});

test(
  "runEntry prints the thrown cause, the Repair and the docs link to standard error and sets the entry's exit code",
  async () => {
    const folder = ownFolder("refusal-entry-run-");
    const script = join(folder, "entry.ts");
    writeFileSync(
      script,
      `import { refusalDocsUrl, runEntry } from ${JSON.stringify(entryModule)};
await runEntry({ check: "probe", repair: "rerun the probe.", docs: refusalDocsUrl({ page: "entry-refusal" }), exitCode: 2 }, () => {
  throw new Error("the probe broke");
});
`,
    );
    const ran = await runFromDeletedFolder(script);
    const expectedDocs = refusalDocsUrl({ page: "entry-refusal" });
    expect({ exit: ran.exit, stderr: ran.stderr, stdout: ran.stdout }).toEqual({
      exit: 2,
      stderr: `probe: the probe broke. Repair: rerun the probe. (${expectedDocs})\n`,
      stdout: "",
    });
  },
  processWatchdog(1),
);

test(
  "runEntry sets the exit code its main returns and prints nothing of its own",
  async () => {
    const folder = ownFolder("refusal-entry-pass-");
    const script = join(folder, "entry.ts");
    writeFileSync(
      script,
      `import { refusalDocsUrl, runEntry } from ${JSON.stringify(entryModule)};
await runEntry({ check: "probe", repair: "rerun the probe.", docs: refusalDocsUrl({ page: "entry-refusal" }) }, () => 3);
`,
    );
    const ran = await runFromDeletedFolder(script);
    expect({ exit: ran.exit, stderr: ran.stderr }).toEqual({
      exit: 3,
      stderr: "",
    });
  },
  processWatchdog(1),
);

test(
  "RED: the #463 form of check-fallow lets a raw error leave with no Repair",
  async () => {
    const raw = rawCheckFallow();
    expect(entryRuleHits(readFileSync(raw, "utf8"))).toHaveLength(1);
    const ran = await runFromDeletedFolder(raw);
    expect(ran.exit, ran.stderr).toBe(1);
    expect(ran.stderr).toContain("ENOENT");
    expect(ran.stderr).not.toContain("Repair:");
  },
  processWatchdog(1),
);

test(
  "GREEN: check-fallow routes every failure through runEntry, so a thrown error prints its cause and a Repair",
  async () => {
    expect(entryRuleHits(readFileSync(checkFallow, "utf8"))).toEqual([]);
    const ran = await runFromDeletedFolder(checkFallow);
    expect(ran.exit, ran.stderr).toBe(1);
    expect(ran.stderr).toMatch(refusalLine("quality:fallow"));
    expect(ran.stderr).toContain("ENOENT");
    expect(ran.stderr).toContain("Repair: run bun run quality:fallow again");
  },
  processWatchdog(1),
);

const namedRepair = /Repair: \S/;

test("refusalOf's RefusalLine brand refuses at compile time any plain string, even one with Repair and a URL", () => {
  const cause: string = "the pipe closed";
  // @ts-expect-error A refusal that names no Repair is not a RefusalLine.
  const unnamed: RefusalLine = `quality:fallow: ${cause}`;
  // @ts-expect-error A bare string, such as error.message, is not a RefusalLine.
  const bare: RefusalLine = cause;
  // @ts-expect-error A plain string cannot forge the RefusalLine brand.
  const forged: RefusalLine = `quality:fallow: ${cause}. Repair: rerun bun run quality:fallow. (${probeDocs})`;
  const named: RefusalLine = buildRefusalLine({
    cause: `quality:fallow: ${cause}`,
    repair: "rerun bun run quality:fallow.",
    docs: probeDocs,
  });
  expect(
    [unnamed, bare, forged, named].map((text) => namedRepair.test(text)),
  ).toEqual([false, false, true, true]);
});
