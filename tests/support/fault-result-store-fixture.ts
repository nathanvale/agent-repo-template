import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { write } from "./fixture-files.ts";
import { gitOutput } from "./git-fixture.ts";

export const faultResultStoreVariable = "FAULT_RESULT_STORE";
const nestingFaultId = "nests";

export type StoreEntry = {
  readonly key: string;
  readonly id: string;
  readonly verdict: string;
  readonly failing: readonly string[];
  readonly commit: string;
  readonly bunVersion: string;
  readonly time: string;
};

export function storeEntries(store: string): StoreEntry[] {
  if (!existsSync(store)) return [];
  return readdirSync(store)
    .toSorted()
    .map(
      (name) =>
        JSON.parse(readFileSync(join(store, name), "utf8")) as StoreEntry,
    );
}

export function resultOf(run: {
  readonly stdout: string;
  readonly stderr: string;
}) {
  const text = run.stdout.trimStart().startsWith("{") ? run.stdout : run.stderr;
  return JSON.parse(text) as {
    readonly message: string;
    readonly result: { readonly data: unknown; readonly exitCode: number };
  };
}

const nestingTest = (
  nestedId: string,
) => `import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { limit } from "../src/limit.ts";

test("N.nests a replay of another planted fault", async () => {
  const nested = Bun.spawn(
    [process.execPath, "run", "--silent", "fault-replay", ${JSON.stringify(nestedId)}],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [out, err] = await Promise.all([
    new Response(nested.stdout).text(),
    new Response(nested.stderr).text(),
    nested.exited,
  ]);
  appendFileSync(process.env.NESTED_LEDGER ?? "/dev/null", out + err);
  expect(() => limit(Number.NaN)).toThrow("limit must be a number");
}, 60_000);
`;

// Platform: Bun 1.4.5's Bun.spawn with no env passes the parent's start-up
// environment, so the nested replay sees only what the outer replay passed.
export function addNestingFault(
  root: string,
  nested: {
    readonly id: string;
    readonly patch: string;
    readonly source: string;
  },
): string {
  write(root, "tests/nest.test.ts", nestingTest(nested.id));
  write(
    root,
    `tests/planted-faults/fault-records/${nestingFaultId}.json`,
    `${JSON.stringify(
      {
        id: nestingFaultId,
        patch: nested.patch,
        testFile: "tests/nest.test.ts",
        title: "^N\\.nests ",
        source: nested.source,
      },
      null,
      2,
    )}\n`,
  );
  gitOutput(root, "add", "--", "tests");
  gitOutput(root, "commit", "--quiet", "-m", "record the nesting fault");
  return nestingFaultId;
}

export function nestedVerdicts(ledger: string): string[] {
  if (!existsSync(ledger)) return [];
  return [
    ...readFileSync(ledger, "utf8").matchAll(
      /\b(KILLED|SURVIVED|STALE|BROKEN|TIMEOUT) (\S+) in \d/g,
    ),
  ].map((match) => `${match[1]} ${match[2]}`);
}
