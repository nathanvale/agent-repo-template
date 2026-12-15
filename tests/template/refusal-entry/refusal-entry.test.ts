import { afterAll, expect, test } from "bun:test";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { refusalOf } from "../../../generated-repository/scripts/refusal-entry.ts";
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

test("refusalOf names the check, the cause and the entry's Repair", () => {
  expect(
    refusalOf(new Error("the report pipe closed"), {
      check: "quality:fallow",
      repair: "run bun run quality:fallow again.",
    }),
  ).toBe(
    "quality:fallow: the report pipe closed. Repair: run bun run quality:fallow again.",
  );
});

test("refusalOf keeps the Repair a cause already names, and never names the check twice", () => {
  const refusal = { check: "names", repair: "the entry's own repair." };
  expect(refusalOf(new Error("x broke. Repair: do y."), refusal)).toBe(
    "names: x broke. Repair: do y.",
  );
  expect(refusalOf(new Error("names: x broke"), refusal)).toBe(
    "names: x broke. Repair: the entry's own repair.",
  );
});

test("refusalOf with causeWithRepair as-is prints a cause that names its Repair as it is, and still names the check on one that does not", () => {
  const refusal = {
    check: "check:names",
    repair: "rerun the names check.",
    causeWithRepair: "as-is",
  } as const;
  expect(refusalOf(new Error("x broke. Repair: do y."), refusal)).toBe(
    "x broke. Repair: do y.",
  );
  expect(refusalOf(new Error("x broke"), refusal)).toBe(
    "check:names: x broke. Repair: rerun the names check.",
  );
});

test("refusalOf gives a cause to a thrown value with no message", () => {
  expect(refusalOf(new Error(""), { check: "c", repair: "rerun c." })).toBe(
    "c: it failed and gave no message. Repair: rerun c.",
  );
  expect(refusalOf("a string", { check: "c", repair: "rerun c." })).toBe(
    "c: a string. Repair: rerun c.",
  );
});

test(
  "runEntry prints the thrown cause and the Repair to standard error and sets the entry's exit code",
  async () => {
    const folder = ownFolder("refusal-entry-run-");
    const script = join(folder, "entry.ts");
    writeFileSync(
      script,
      `import { runEntry } from ${JSON.stringify(entryModule)};
await runEntry({ check: "probe", repair: "rerun the probe.", exitCode: 2 }, () => {
  throw new Error("the probe broke");
});
`,
    );
    const ran = await runFromDeletedFolder(script);
    expect({ exit: ran.exit, stderr: ran.stderr, stdout: ran.stdout }).toEqual({
      exit: 2,
      stderr: "probe: the probe broke. Repair: rerun the probe.\n",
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
      `import { runEntry } from ${JSON.stringify(entryModule)};
await runEntry({ check: "probe", repair: "rerun the probe." }, () => 3);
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

type RefusalText = ReturnType<typeof refusalOf>;
const namedRepair = /Repair: \S/;

test("refusalOf's text type refuses at compile time a refusal that names no Repair", () => {
  const cause: string = "the pipe closed";
  // @ts-expect-error A refusal that names no Repair is not refusal text.
  const unnamed: RefusalText = `quality:fallow: ${cause}`;
  // @ts-expect-error A bare string, such as error.message, is not refusal text.
  const bare: RefusalText = cause;
  const named: RefusalText = `quality:fallow: ${cause}. Repair: rerun bun run quality:fallow.`;
  expect([unnamed, bare, named].map((text) => namedRepair.test(text))).toEqual([
    false,
    false,
    true,
  ]);
});
