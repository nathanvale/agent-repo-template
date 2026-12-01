import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { recordedAdditionProblems } from "../../../scripts/glossary-additions.ts";
import {
  recordedHitsFile,
  recordedUnusedTermsFile,
} from "../../../scripts/glossary.ts";
import { git } from "../../support/git-fixture.ts";
import { namesCheckFixture, put } from "./names-check-fixture.ts";

const { emptyRepository } = namesCheckFixture();
const fileSizeList = "scripts/file-size-recorded-hits.json";
const token = " x";

function repositoryWithBase(files: Readonly<Record<string, string>>) {
  const root = emptyRepository();
  put(root, recordedHitsFile, JSON.stringify({ hits: [] }));
  put(root, recordedUnusedTermsFile, JSON.stringify({ terms: [] }));
  const paths = [recordedHitsFile, recordedUnusedTermsFile];
  for (const [path, content] of Object.entries(files)) {
    put(root, path, content);
    paths.push(path);
  }
  git(root, "add", "--", ...paths);
  git(root, "commit", "--quiet", "-m", "base");
  return {
    root,
    problems: (current: unknown): string[] => {
      put(root, fileSizeList, JSON.stringify(current));
      return recordedAdditionProblems(root, "HEAD", (path) =>
        existsSync(join(root, path))
          ? readFileSync(join(root, path), "utf8")
          : undefined,
      );
    },
  };
}

test("admits a new temporary file-size entry without approved when the file existed at base with at least tokens", () => {
  const { problems } = repositoryWithBase({
    "docs/big.md": token.repeat(6_001),
  });
  expect(
    problems({
      "docs/big.md": {
        lifetime: "temporary",
        reason: "over the limit before the template upgrade to abc1234",
        tokens: 6_001,
      },
    }),
  ).toEqual([]);
});

test("admits a raised temporary tokens cap up to the file size at base and refuses above base size", () => {
  const { problems } = repositoryWithBase({
    "docs/big.md": token.repeat(6_001),
    [fileSizeList]: JSON.stringify({
      "docs/big.md": {
        lifetime: "temporary",
        reason: "Recorded earlier.",
        tokens: 5_500,
      },
    }),
  });
  expect(
    problems({
      "docs/big.md": {
        lifetime: "temporary",
        reason: "Recorded earlier.",
        tokens: 6_001,
      },
    }),
  ).toEqual([]);

  const aboveBase = problems({
    "docs/big.md": {
      lifetime: "temporary",
      reason: "Recorded earlier.",
      tokens: 6_002,
    },
  });
  expect(aboveBase).toHaveLength(1);
  expect(aboveBase[0]).toContain("so this change widens what");
});

test("declines a new standing entry without approved even when the file was over the limit at base", () => {
  const { problems } = repositoryWithBase({
    "docs/big.md": token.repeat(6_001),
    [fileSizeList]: JSON.stringify({}),
  });
  const refused = problems({
    "docs/big.md": {
      lifetime: "standing",
      reason: "Permanent exception without approval.",
    },
  });
  expect(refused).toHaveLength(1);
  expect(refused[0]).toContain("docs/big.md");
  expect(refused[0]).toContain("so this change widens what");
});

test("declines a hand-added temporary entry for a file that was not over the limit at base", () => {
  const { problems } = repositoryWithBase({
    "docs/small.md": token.repeat(100),
    [fileSizeList]: JSON.stringify({}),
  });
  const refused = problems({
    "docs/small.md": {
      lifetime: "temporary",
      reason: "Hand-added entry.",
      tokens: 5_001,
    },
  });
  expect(refused).toHaveLength(1);
  expect(refused[0]).toContain("docs/small.md");
  expect(refused[0]).toContain("so this change widens what");
});

test("declines a hand-added temporary entry for a new file that did not exist at base", () => {
  const { root, problems } = repositoryWithBase({
    [fileSizeList]: JSON.stringify({}),
  });
  put(root, "docs/new-big.md", token.repeat(6_001));
  const refused = problems({
    "docs/new-big.md": {
      lifetime: "temporary",
      reason: "New file in this change.",
      tokens: 6_001,
    },
  });
  expect(refused).toHaveLength(1);
  expect(refused[0]).toContain("docs/new-big.md");
  expect(refused[0]).toContain("so this change widens what");
});

test("accepts an existing standing entry without tokens and refuses invalid token shapes", () => {
  const { problems } = repositoryWithBase({
    [fileSizeList]: JSON.stringify({
      "tests/planted-faults/fault-records.json": {
        lifetime: "standing",
        reason: "Fault replay keeps its records in one file.",
      },
    }),
  });
  expect(
    problems({
      "tests/planted-faults/fault-records.json": {
        lifetime: "standing",
        reason: "Fault replay keeps its records in one file.",
      },
    }),
  ).toEqual([]);
  expect(() =>
    problems({
      "docs/big.md": {
        lifetime: "temporary",
        reason: "Missing tokens.",
      },
    }),
  ).toThrow("Repair:");
  expect(() =>
    problems({
      "docs/big.md": {
        lifetime: "standing",
        reason: "Standing with tokens.",
        tokens: 6_001,
      },
    }),
  ).toThrow("Repair:");
});
