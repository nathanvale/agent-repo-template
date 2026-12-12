import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import {
  type Fault,
  faultRecordsFolder,
  patchFolder,
  type RecordFileListing,
  readRecords,
  recordFilePath,
} from "../../../src/planted-faults/records.ts";

const repositoryRoot = join(import.meta.dir, "../../..");

type RecordPatchIntegrityResult =
  | { readonly kind: "ok" }
  | { readonly kind: "refused"; readonly problems: readonly string[] };

const byCodeUnit = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function checkRecordPatchIntegrity(
  records: readonly Fault[],
  patchFiles: readonly string[],
): RecordPatchIntegrityResult {
  const problems: string[] = [];
  const knownPatches = new Set(
    patchFiles.map((name) => `${patchFolder}/${name}`),
  );
  const owners = new Map<string, Fault["id"][]>();
  for (const record of records) {
    const existing = owners.get(record.patch);
    if (existing === undefined) owners.set(record.patch, [record.id]);
    else existing.push(record.id);
    if (!knownPatches.has(record.patch))
      problems.push(
        `${recordFilePath(record.id)} names ${record.patch}, which does not exist in ${patchFolder}. Repair: add ${record.patch} or delete ${recordFilePath(record.id)}.`,
      );
  }
  for (const [patch, ids] of [...owners.entries()].toSorted(([a], [b]) =>
    byCodeUnit(a, b),
  ))
    if (ids.length > 1)
      problems.push(
        `${patch} is named by multiple fault records (${ids.join(", ")}). Repair: give each fault record its own patch file.`,
      );
  for (const name of [...patchFiles].toSorted(byCodeUnit)) {
    const patch = `${patchFolder}/${name}`;
    if (!owners.has(patch))
      problems.push(
        `${patch} has no fault record in ${faultRecordsFolder}. Repair: add its record file or delete ${patch}.`,
      );
  }
  return problems.length === 0 ? { kind: "ok" } : { kind: "refused", problems };
}

function listingFor(options: {
  readonly files?: Readonly<Record<string, string>>;
  readonly order?: readonly string[];
  readonly existingPaths?: ReadonlySet<string>;
  readonly folderExists?: boolean;
  readonly legacyExists?: boolean;
}): RecordFileListing {
  const files = options.files ?? {};
  const entries = options.order ?? Object.keys(files);
  const folderExists = options.folderExists ?? entries.length > 0;
  const legacyExists = options.legacyExists ?? false;
  const existingPaths = options.existingPaths ?? new Set<string>();
  return {
    exists: (path: string) => {
      if (path.endsWith("/tests/planted-faults/fault-records.json"))
        return legacyExists;
      if (path.endsWith("/tests/planted-faults/fault-records"))
        return folderExists;
      for (const rel of existingPaths) {
        if (path.endsWith(`/${rel}`)) return true;
      }
      return false;
    },
    listFolder: () => [...entries],
    readText: (path: string) => {
      const name = path.split("/").at(-1) ?? "";
      const text = files[name];
      if (text === undefined) throw new Error(`Missing test file: ${path}`);
      return text;
    },
  };
}

function recordJson(
  id: string,
  overrides: Readonly<Record<string, unknown>> = {},
): string {
  return JSON.stringify(
    {
      id,
      patch: `tests/planted-faults/patches/${id}.patch`,
      testFile: "tests/limit.test.ts",
      title: "^L\\.refuses ",
      source: `${id} fix: guard`,
      ...overrides,
    },
    null,
    2,
  );
}

describe("readRecords folder contract", () => {
  const existing = new Set(["tests/limit.test.ts"]);

  test("returns records sorted by id regardless of injected listing order", () => {
    const ids = ["zeta-limit", "alpha-limit", "middle-limit"];
    const files = Object.fromEntries(
      ids.map((id) => [`${id}.json`, recordJson(id)]),
    );
    const result = readRecords(
      "/virtual-root",
      listingFor({
        files,
        order: ids.map((id) => `${id}.json`),
        existingPaths: existing,
      }),
    );
    expect(result.kind).toBe("records");
    if (result.kind === "records") {
      expect(result.records.map(({ id }) => String(id))).toEqual([
        "alpha-limit",
        "middle-limit",
        "zeta-limit",
      ]);
    }
  });

  test("property: every permutation of an injected listing yields the same id-sorted records", () => {
    const ids = ["01-a", "02-b", "03-c", "04-d", "05-e"];
    const files = Object.fromEntries(
      ids.map((id) => [`${id}.json`, recordJson(id)]),
    );
    const orders: readonly (readonly string[])[] = [
      ["05-e.json", "04-d.json", "03-c.json", "02-b.json", "01-a.json"],
      ["03-c.json", "01-a.json", "05-e.json", "02-b.json", "04-d.json"],
      ["02-b.json", "05-e.json", "01-a.json", "04-d.json", "03-c.json"],
      ["04-d.json", "02-b.json", "05-e.json", "03-c.json", "01-a.json"],
    ];
    for (const order of orders) {
      const result = readRecords(
        "/virtual-root",
        listingFor({ files, order, existingPaths: existing }),
      );
      expect(result.kind).toBe("records");
      if (result.kind === "records") {
        expect(result.records.map(({ id }) => String(id))).toEqual(ids);
      }
    }
  });

  test("refuses a file whose name does not match its id, naming the file and Repair", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["wrong-name.json", "actual-id"],
      ["Actual-Id.json", "actual-id"],
      ["actual-id-extra.json", "actual-id"],
    ];
    for (const [fileName, id] of cases) {
      const result = readRecords(
        "/virtual-root",
        listingFor({
          files: { [fileName]: recordJson(id) },
          existingPaths: existing,
        }),
      );
      expect(result.kind).toBe("refused");
      if (result.kind === "refused") {
        expect(result.file).toBe(`${faultRecordsFolder}/${fileName}`);
        expect(result.message).toContain(`${faultRecordsFolder}/${fileName}`);
        expect(result.message).toContain(id);
        expect(result.message).toContain("Repair:");
      }
    }
  });

  test("refuses two ids that differ only by letter case, naming the file and Repair", () => {
    const pairs: readonly (readonly [string, string])[] = [
      ["abc1234-limit", "ABC1234-limit"],
      ["abc1234-limit", "abc1234-Limit"],
      ["front-door-check", "front-door-Check"],
    ];
    for (const [first, second] of pairs) {
      const result = readRecords(
        "/virtual-root",
        listingFor({
          files: {
            [`${first}.json`]: recordJson(first),
            [`${second}.json`]: recordJson(second),
          },
          order: [`${first}.json`, `${second}.json`],
          existingPaths: existing,
        }),
      );
      expect(result.kind).toBe("refused");
      if (result.kind === "refused") {
        expect(result.file).toBe(`${faultRecordsFolder}/${second}.json`);
        expect(result.message).toContain(
          `${faultRecordsFolder}/${second}.json`,
        );
        expect(result.message).toContain("Repair:");
      }
    }
  });

  test("refuses the old tests/planted-faults/fault-records.json if present, naming the file and Repair", () => {
    const result = readRecords(
      "/virtual-root",
      listingFor({
        files: { "abc1234-limit.json": recordJson("abc1234-limit") },
        legacyExists: true,
        existingPaths: existing,
      }),
    );
    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.file).toBe("tests/planted-faults/fault-records.json");
      expect(result.message).toContain(
        "tests/planted-faults/fault-records.json",
      );
      expect(result.message).toContain("Repair:");
      expect(result.message).toContain(faultRecordsFolder);
    }
  });

  test("skips dotfiles such as .DS_Store beside valid records while still refusing other non-json files", () => {
    const ignored = readRecords(
      "/virtual-root",
      listingFor({
        files: {
          ".DS_Store": "junk",
          "abc1234-limit.json": recordJson("abc1234-limit"),
        },
        order: [".DS_Store", "abc1234-limit.json"],
        existingPaths: existing,
      }),
    );
    expect(ignored.kind).toBe("records");
    if (ignored.kind === "records") {
      expect(ignored.records.map(({ id }) => String(id))).toEqual([
        "abc1234-limit",
      ]);
    }

    const refused = readRecords(
      "/virtual-root",
      listingFor({
        files: {
          "notes.txt": "junk",
          "abc1234-limit.json": recordJson("abc1234-limit"),
        },
        order: ["notes.txt", "abc1234-limit.json"],
        existingPaths: existing,
      }),
    );
    expect(refused.kind).toBe("refused");
  });
});

describe("one-to-one integrity between fault records and patches", () => {
  test("repository records and patches are one-to-one through an independent patch listing", () => {
    const loaded = readRecords(repositoryRoot);
    expect(loaded.kind).toBe("records");
    if (loaded.kind !== "records") return;

    const patchFiles = readdirSync(
      join(repositoryRoot, "tests/planted-faults/patches"),
    );
    expect(patchFiles.length).toBeGreaterThan(0);
    expect(loaded.records.length).toBe(patchFiles.length);

    const integrity = checkRecordPatchIntegrity(loaded.records, patchFiles);
    expect(integrity).toEqual({ kind: "ok" });
  });

  test("refuses an orphan patch, a missing patch, and two records sharing one patch", () => {
    const loaded = readRecords(
      "/virtual-root",
      listingFor({
        files: {
          "a-limit.json": recordJson("a-limit"),
          "b-limit.json": recordJson("b-limit", {
            patch: "tests/planted-faults/patches/a-limit.patch",
          }),
        },
        existingPaths: new Set(["tests/limit.test.ts"]),
      }),
    );
    expect(loaded.kind).toBe("records");
    if (loaded.kind !== "records") return;
    const [only, second] = loaded.records;
    if (only === undefined || second === undefined)
      throw new Error("Expected two records.");

    const orphanPatch = checkRecordPatchIntegrity(
      [only],
      ["a-limit.patch", "orphan.patch"],
    );
    expect(orphanPatch.kind).toBe("refused");
    if (orphanPatch.kind === "refused") {
      expect(orphanPatch.problems.join("\n")).toContain("orphan.patch");
      expect(orphanPatch.problems.join("\n")).toContain("Repair:");
    }

    const missingPatch = checkRecordPatchIntegrity([only], []);
    expect(missingPatch.kind).toBe("refused");
    if (missingPatch.kind === "refused") {
      expect(missingPatch.problems.join("\n")).toContain("a-limit.patch");
      expect(missingPatch.problems.join("\n")).toContain("Repair:");
    }

    const sharedPatch = checkRecordPatchIntegrity(
      [only, second],
      ["a-limit.patch"],
    );
    expect(sharedPatch.kind).toBe("refused");
    if (sharedPatch.kind === "refused") {
      expect(sharedPatch.problems.join("\n")).toContain("a-limit.patch");
      expect(sharedPatch.problems.join("\n")).toContain("Repair:");
    }
  });
});
