import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { pendingCommand } from "../../../src/pending/command.ts";
import { plantedFaultAddCommand } from "../../../src/planted-faults/command.ts";
import {
  type Fault,
  readRecords,
  readRecordsOrThrow,
  recordFilePath,
} from "../../../src/planted-faults/records.ts";
import { cliCauses } from "../../../src/shared/causes.ts";
import { pendingIdentity } from "../../../src/shared/state-home.ts";
import { write } from "../../support/fixture-files.ts";
import { commit, gitOutput } from "../../support/git-fixture.ts";
import {
  createPlantedFaultFixture,
  faultId,
  guarded,
  limitTests,
  recordsFolder,
  sample,
  unguarded,
} from "../../support/planted-fault-in-process-fixture.ts";

const { folder, isolated, repository } = createPlantedFaultFixture();

describe("readRecords", () => {
  function recordsIn(
    entries: Readonly<Record<string, string>> | null,
    files: string[] = [],
  ): string {
    const root = folder("planted-faults-records-");
    for (const file of files) write(root, file, "");
    if (entries !== null) {
      for (const [name, content] of Object.entries(entries))
        write(root, `${recordsFolder}/${name}`, content);
    }
    return root;
  }

  test("gives no records when the records folder is absent", () => {
    expect(readRecords(recordsIn(null))).toEqual({
      kind: "records",
      records: [],
    });
  });

  test("reads each record sorted by id, with every field", () => {
    const other: Fault = { ...sample, id: faultId("def5678-other") };
    const root = recordsIn(
      {
        [`${other.id}.json`]: JSON.stringify(other),
        [`${sample.id}.json`]: JSON.stringify(sample),
      },
      ["tests/limit.test.ts"],
    );

    expect(readRecords(root)).toEqual({
      kind: "records",
      records: [sample, other],
    });
  });

  test("keeps only the named fields of a record", () => {
    const root = recordsIn(
      {
        [`${sample.id}.json`]: JSON.stringify({ ...sample, extra: "ignored" }),
      },
      ["tests/limit.test.ts"],
    );

    expect(readRecords(root)).toEqual({
      kind: "records",
      records: [sample],
    });
  });

  test("reads removesBound true for a fault whose only symptom is a timeout", () => {
    const root = recordsIn(
      {
        [`${sample.id}.json`]: JSON.stringify({
          ...sample,
          removesBound: true,
        }),
      },
      ["tests/limit.test.ts"],
    );

    expect(readRecords(root)).toEqual({
      kind: "records",
      records: [{ ...sample, removesBound: true }],
    });
  });

  test.each([
    ["false", false],
    ['"yes"', "yes"],
  ])("refuses removesBound %s and gives its repair", (shown, value) => {
    const root = recordsIn(
      {
        [`${sample.id}.json`]: JSON.stringify({
          ...sample,
          removesBound: value,
        }),
      },
      ["tests/limit.test.ts"],
    );

    expect(readRecords(root)).toEqual({
      kind: "refused",
      file: recordFilePath(sample.id),
      message: `${recordFilePath(sample.id)} has removesBound ${shown}. Repair: write true for a fault whose only symptom is a timeout, or leave it out.`,
    });
  });

  test("refuses a file that is not JSON", () => {
    const root = recordsIn({ [`${sample.id}.json`]: "not json" });
    const result = readRecords(root);

    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.file).toBe(recordFilePath(sample.id));
      expect(result.message).toContain("is not valid JSON");
      expect(result.message).toContain("Repair:");
    }
  });

  test.each([
    ["id", "name it <fix short sha>-<source file name>."],
    [
      "patch",
      "name the planted fault's patch under tests/planted-faults/patches.",
    ],
    ["testFile", "name a test file relative to the repository root."],
    [
      "title",
      "name the bun test -t pattern that selects the test that kills the planted fault.",
    ],
    ["source", "name it <fix short sha> <fix subject>."],
  ])("refuses a record with no %s and gives its repair", (field, repair) => {
    const record: Record<string, unknown> = { ...sample };
    delete record[field];
    const root = recordsIn({ [`${sample.id}.json`]: JSON.stringify(record) }, [
      "tests/limit.test.ts",
    ]);

    expect(readRecords(root)).toEqual({
      kind: "refused",
      file: recordFilePath(sample.id),
      message: `${recordFilePath(sample.id)} needs a non-empty string ${field}. Repair: ${repair}`,
    });
  });

  test("refuses a record whose field is empty or not text", () => {
    const empty = recordsIn(
      { [`${sample.id}.json`]: JSON.stringify({ ...sample, title: "" }) },
      ["tests/limit.test.ts"],
    );
    const number = recordsIn(
      { [`${sample.id}.json`]: JSON.stringify({ ...sample, patch: 3 }) },
      ["tests/limit.test.ts"],
    );

    expect(readRecords(empty)).toMatchObject({
      kind: "refused",
      file: recordFilePath(sample.id),
    });
    expect(readRecords(number)).toMatchObject({
      kind: "refused",
      file: recordFilePath(sample.id),
    });
  });

  test.each([
    ["null", "null"],
    ["a string", '"abc"'],
    ["a number", "7"],
  ])("refuses a record that is %s", (_name, entry) => {
    const root = recordsIn({ [`${sample.id}.json`]: entry });
    const result = readRecords(root);

    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.message).toContain(
        `${recordFilePath(sample.id)} needs a non-empty string id.`,
      );
    }
  });

  test("refuses a record whose test file does not exist", () => {
    const root = recordsIn({ [`${sample.id}.json`]: JSON.stringify(sample) });

    expect(readRecords(root)).toEqual({
      kind: "refused",
      file: recordFilePath(sample.id),
      message: `${recordFilePath(sample.id)} names testFile tests/limit.test.ts, which does not exist. Repair: name a test file relative to the repository root.`,
    });
  });

  test("reads the folder under the root it is given, not another", () => {
    const left = recordsIn({ [`${sample.id}.json`]: JSON.stringify(sample) }, [
      "tests/limit.test.ts",
    ]);
    const right = recordsIn(null);

    expect(readRecords(left)).toEqual({ kind: "records", records: [sample] });
    expect(readRecords(right)).toEqual({ kind: "records", records: [] });
  });
});

describe("planted-fault add", () => {
  function fixed() {
    const root = repository("planted-faults-add-");
    commit(root, "base", {
      "src/limit.ts": unguarded,
      "src/other.ts": "a\n",
      "src/untouched.ts": "a\n",
    });
    const fix = commit(root, "fix: refuse a NaN limit", {
      "src/limit.ts": guarded,
      "src/other.ts": "b\n",
      "tests/limit.test.ts": limitTests,
    });
    const full = gitOutput(root, "rev-parse", "HEAD").trim();
    return { root, fix, full };
  }

  async function added(root: string, args: readonly string[]) {
    const stateHome = join(folder("planted-faults-add-state-"), "state");
    const state = stateAddon({ root: stateHome, report: pendingIdentity });
    const contract = contractFor({
      cli: "bun-typescript-template",
      causes: cliCauses,
      installedAddons: ["state"],
      state: state.descriptor,
      commands: [
        plantedFaultAddCommand(state, stateHome),
        pendingCommand(state, stateHome),
      ],
    });
    const run = await isolated(() =>
      runInProcess(contract, { emergencyRecord: state.emergencyRecord })([
        "planted-fault",
        "add",
        ...args,
        "--root",
        root,
        "--json",
      ]),
    );
    if (run.result.kind !== "envelope")
      throw new Error(`planted-fault add gave ${run.result.kind}.`);
    const { exitCode, envelope } = run.result;
    return {
      exitCode,
      causeCode: envelope.result.causeCode,
      message: envelope.message,
      leftovers: run.leftovers,
    };
  }

  function savedRecords(root: string): readonly Fault[] {
    return readRecordsOrThrow(root);
  }

  const args = (fix: string) => [
    fix,
    "src/limit.ts",
    "tests/limit.test.ts",
    "^L\\.refuses ",
  ];

  test("stores the fix's reverse hunk and a record file naming it", async () => {
    const { root, fix, full } = fixed();

    const run = await added(root, args(fix));

    const id = faultId(`${fix}-limit`);
    expect(run.exitCode, run.message).toBe(0);
    expect(run.causeCode).toBe("SUCCESS_COMPLETED");
    expect(run.message).toBe(
      `Added ${id}. Replay it: bun run fault-replay ${id}`,
    );
    expect(savedRecords(root)).toEqual([
      {
        id,
        patch: `tests/planted-faults/patches/${id}.patch`,
        testFile: "tests/limit.test.ts",
        title: "^L\\.refuses ",
        source: `${fix} fix: refuse a NaN limit`,
      },
    ]);
    expect(
      readFileSync(
        join(root, `tests/planted-faults/patches/${id}.patch`),
        "utf8",
      ),
    ).toBe(gitOutput(root, "diff", full, `${full}^`, "--", "src/limit.ts"));
    expect(readFileSync(join(root, recordFilePath(id)), "utf8")).toEndWith(
      "}\n",
    );
    expect(run.leftovers).toEqual([]);
  });

  test("the stored patch applies to the fixed tree and removes the fix", async () => {
    const { root, fix } = fixed();
    await added(root, args(fix));

    gitOutput(
      root,
      "apply",
      join(root, `tests/planted-faults/patches/${fix}-limit.patch`),
    );

    expect(readFileSync(join(root, "src/limit.ts"), "utf8")).toBe(unguarded);
  });

  test("accepts a full sha and records the short one", async () => {
    const { root, fix, full } = fixed();

    const run = await added(root, [full, ...args(fix).slice(1)]);

    expect(run.exitCode, run.message).toBe(0);
    expect(run.message).toStartWith(`Added ${fix}-limit.`);
    expect(savedRecords(root)[0]?.source).toBe(
      `${fix} fix: refuse a NaN limit`,
    );
  });

  test("adds to the records already there, sorted by id", async () => {
    const { root, fix } = fixed();
    const first = await added(root, args(fix));
    expect(first.exitCode, first.message).toBe(0);

    const second = await added(root, [
      fix,
      "src/other.ts",
      "tests/limit.test.ts",
      "x",
    ]);

    expect(second.exitCode, second.message).toBe(0);
    expect(savedRecords(root).map(({ id, title }) => [id, title])).toEqual([
      [faultId(`${fix}-limit`), "^L\\.refuses "],
      [faultId(`${fix}-other`), "x"],
    ]);
  });

  test("names the id after the source file without its extension", async () => {
    const root = repository("planted-faults-add-name-");
    commit(root, "base", { Makefile: "a\n", "src/x.tar.gz": "a\n" });
    commit(root, "fix: both", { Makefile: "b\n", "src/x.tar.gz": "b\n" });
    write(root, "t.test.ts", "");
    const short = gitOutput(root, "rev-parse", "--short", "HEAD").trim();

    const plain = await added(root, [short, "Makefile", "t.test.ts", "t"]);
    const dotted = await added(root, [short, "src/x.tar.gz", "t.test.ts", "t"]);

    expect(plain.exitCode, plain.message).toBe(0);
    expect(dotted.exitCode, dotted.message).toBe(0);
    expect(savedRecords(root).map(({ id }) => id)).toEqual([
      faultId(`${short}-Makefile`),
      faultId(`${short}-x.tar`),
    ]);
  });

  test("refuses an id already recorded and leaves the files as they were", async () => {
    const { root, fix } = fixed();
    await added(root, args(fix));
    const id = faultId(`${fix}-limit`);
    const recordFile = join(root, recordFilePath(id));
    const before = readFileSync(recordFile, "utf8");
    const patchPath = join(
      root,
      `tests/planted-faults/patches/${fix}-limit.patch`,
    );
    writeFileSync(patchPath, "edited by hand\n");

    const run = await added(root, args(fix));

    expect(run.exitCode, run.message).toBe(3);
    expect(run.causeCode).toBe("DOMAIN_PLANTED_FAULT_DUPLICATE");
    expect(run.message).toBe(
      `${recordsFolder} already lists ${fix}-limit. Repair: plant it again by hand, run git diff -- 'src/limit.ts' > 'tests/planted-faults/patches/${fix}-limit.patch', then undo the planted edit; or add the new record by hand under another id.`,
    );
    expect(readFileSync(recordFile, "utf8")).toBe(before);
    expect(readFileSync(patchPath, "utf8")).toBe("edited by hand\n");
  });

  test.each([
    ["the fix sha", 0, "sha"],
    ["the source path", 1, "source-path"],
    ["the test file", 2, "test-file"],
    ["the title", 3, "title"],
  ])("refuses with usage when %s is missing", async (_name, missing, named) => {
    const { root, fix } = fixed();
    const given = args(fix).slice(0, missing);

    const run = await added(root, given);

    expect(run.exitCode, run.message).toBe(2);
    expect(run.causeCode).toBe("USAGE_INVALID_INVOCATION");
    expect(run.message).toBe(`The required argument ${named} is missing.`);
    expect(existsSync(join(root, recordsFolder))).toBe(false);
  });

  test("refuses and names the short sha when the fix leaves the source path alone", async () => {
    const { root, fix } = fixed();

    const run = await added(root, [
      fix,
      "src/untouched.ts",
      "tests/limit.test.ts",
      "t",
    ]);

    expect(run.exitCode, run.message).toBe(3);
    expect(run.causeCode).toBe("DOMAIN_PLANTED_FAULT_UNCHANGED");
    expect(run.message).toBe(
      `${fix} does not change src/untouched.ts. Repair: pass a path that git diff --name-only ${fix}^ ${fix} lists.`,
    );
    expect(existsSync(join(root, recordsFolder))).toBe(false);
    expect(existsSync(join(root, "tests/planted-faults"))).toBe(false);
  });

  test("refuses a sha that is no commit, in git's words", async () => {
    const { root } = fixed();

    const run = await added(root, [
      "nope",
      "src/limit.ts",
      "tests/limit.test.ts",
      "t",
    ]);

    expect(run.causeCode).toBe("DOMAIN_PLANTED_FAULT_INVALID");
    expect(run.message).toStartWith("git rev-parse --verify nope^{commit}:");
  });

  test("refuses a test file that does not exist and writes nothing", async () => {
    const { root, fix } = fixed();

    const run = await added(root, [
      fix,
      "src/limit.ts",
      "tests/missing.test.ts",
      "t",
    ]);

    expect(run.causeCode).toBe("DOMAIN_PLANTED_FAULT_INVALID");
    expect(run.message).toBe(
      "planted-fault:add names testFile tests/missing.test.ts, which does not exist. Repair: name a test file relative to the repository root.",
    );
    expect(existsSync(join(root, recordsFolder))).toBe(false);
    expect(existsSync(join(root, "tests/planted-faults"))).toBe(false);
  });

  test("works in the repository it is given, not the working directory's", async () => {
    const { root, fix } = fixed();
    const elsewhere = repository("planted-faults-add-elsewhere-");
    commit(elsewhere, "base", { "src/limit.ts": "x\n" });

    const run = await added(root, args(fix));

    expect(run.exitCode, run.message).toBe(0);
    expect(existsSync(join(elsewhere, recordsFolder))).toBe(false);
    expect(readdirSync(join(root, "tests/planted-faults")).sort()).toEqual([
      "fault-records",
      "patches",
    ]);
  });
});
