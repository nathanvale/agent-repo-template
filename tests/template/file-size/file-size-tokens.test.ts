import { afterEach, expect, test } from "bun:test";
import { runFileSizeCheck } from "../../../scripts/check-file-size.ts";
import { recordedHitsFile as namesRecordedHitsFile } from "../../../scripts/glossary.ts";
import { write } from "../../support/fixture-files.ts";
import { gitEnv, inherited } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  fileSizeRecordedHitsPath as recordedHits,
  fixtureRepository,
  removeFixtureTrees,
  runFixtureGit,
} from "../names-check/fixture-tree.ts";

const token = " x";

afterEach(removeFixtureTrees);

function checkInProcess(tree: string, args: readonly string[] = []) {
  const previous = process.env;
  process.env = { ...inherited(), ...gitEnv };
  try {
    return runFileSizeCheck(args, tree);
  } finally {
    process.env = previous;
  }
}

test(
  "a temporary entry without tokens is declined with a repair line naming tokens",
  async () => {
    const tree = await fixtureRepository();
    write(
      tree,
      recordedHits,
      JSON.stringify({
        "docs/big.md": {
          lifetime: "temporary",
          reason: "Pre-existing oversized document.",
        },
      }),
    );

    const result = checkInProcess(tree);
    expect(result.code, `${result.stderr}${result.stdout}`).toBe(2);
    expect(result.stderr).toContain('"docs/big.md"');
    expect(result.stderr).toContain("tokens");
    expect(result.stderr).toContain("Repair:");
  },
  processWatchdog(5),
);

test(
  "a standing entry with tokens is declined with a repair line naming tokens",
  async () => {
    const tree = await fixtureRepository();
    write(
      tree,
      recordedHits,
      JSON.stringify({
        "docs/big.md": {
          lifetime: "standing",
          reason: "Accepted permanent oversized document.",
          tokens: 6_001,
        },
      }),
    );

    const result = checkInProcess(tree);
    expect(result.code, `${result.stderr}${result.stdout}`).toBe(2);
    expect(result.stderr).toContain('"docs/big.md"');
    expect(result.stderr).toContain("tokens");
    expect(result.stderr).toContain("Repair:");
  },
  processWatchdog(5),
);

test(
  "a temporary recorded file that grows above its recorded tokens is declined naming the file and both sizes",
  async () => {
    const tree = await fixtureRepository();
    const target = "docs/big.md";
    write(
      tree,
      recordedHits,
      JSON.stringify({
        [target]: {
          lifetime: "temporary",
          reason: "Pre-existing oversized document.",
          tokens: 6_001,
        },
      }),
    );
    write(tree, target, token.repeat(6_001));
    await runFixtureGit(tree, "add", "--", recordedHits, target);

    expect(checkInProcess(tree)).toMatchObject({ code: 0, stderr: "" });

    write(tree, target, token.repeat(6_100));
    const grown = checkInProcess(tree);
    expect(grown.code, `${grown.stderr}${grown.stdout}`).toBe(1);
    expect(grown.stderr).toContain(`"${target}"`);
    expect(grown.stderr).toContain("6100");
    expect(grown.stderr).toContain("6001");
  },
  processWatchdog(5),
);

test(
  "a standing recorded file has no cap and is admitted when it grows",
  async () => {
    const tree = await fixtureRepository();
    const target = "docs/big.md";
    write(
      tree,
      recordedHits,
      JSON.stringify({
        [target]: {
          lifetime: "standing",
          reason: "Accepted permanent oversized document.",
        },
      }),
    );
    write(tree, target, token.repeat(6_001));
    await runFixtureGit(tree, "add", "--", recordedHits, target);
    expect(checkInProcess(tree)).toMatchObject({ code: 0, stderr: "" });

    write(tree, target, token.repeat(6_100));
    const grown = checkInProcess(tree);
    expect(grown).toMatchObject({ code: 0, stderr: "" });
    expect(grown.stdout).toContain(`"${target}": 6100 tokens`);
  },
  processWatchdog(5),
);

test(
  "the scan skips an oversized names recorded-hits.json staged and unstaged while refusing another oversized JSON file",
  async () => {
    const tree = await fixtureRepository();
    const oversizedJson = JSON.stringify({
      hits: Array.from({ length: 200 }, (_, index) => ({
        path: `src/file-${index}.ts`,
        word: "kind",
        declaration: `ThingKind${index}`,
        reason: "Pre-existing in the repository before template upgrade.",
      })),
    });
    write(tree, recordedHits, "{}");
    write(tree, namesRecordedHitsFile, oversizedJson);
    await runFixtureGit(tree, "add", "--", recordedHits, namesRecordedHitsFile);

    expect(checkInProcess(tree, ["--staged"])).toMatchObject({
      code: 0,
      stderr: "",
    });
    expect(checkInProcess(tree)).toMatchObject({
      code: 0,
      stderr: "",
    });

    const otherJson = "docs/other.json";
    write(tree, otherJson, oversizedJson);
    await runFixtureGit(tree, "add", "--", otherJson);

    const stagedOther = checkInProcess(tree, ["--staged"]);
    expect(stagedOther.code, `${stagedOther.stderr}${stagedOther.stdout}`).toBe(
      1,
    );
    expect(stagedOther.stderr).toContain(`"${otherJson}"`);
    expect(stagedOther.stderr).toContain("exceeds the 5000-token limit");

    const unstagedOther = checkInProcess(tree);
    expect(
      unstagedOther.code,
      `${unstagedOther.stderr}${unstagedOther.stdout}`,
    ).toBe(1);
    expect(unstagedOther.stderr).toContain(`"${otherJson}"`);
    expect(unstagedOther.stderr).toContain("exceeds the 5000-token limit");
  },
  processWatchdog(8),
);

test(
  "the file-size command refuses a recorded hit naming recorded-hits/names-check.json",
  async () => {
    const tree = await fixtureRepository();
    write(
      tree,
      recordedHits,
      JSON.stringify({
        [namesRecordedHitsFile]: {
          lifetime: "temporary",
          reason: "Machine-written.",
          tokens: 5_001,
        },
      }),
    );

    expect(checkInProcess(tree)).toEqual({
      code: 2,
      stdout: "",
      stderr: `check:file-size: ${recordedHits} names excluded path "${namesRecordedHitsFile}". Remove its entry. Repair: resolve the Git or filesystem error and run the gate again. (https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/check-file-size.md)\n`,
    });
  },
  processWatchdog(5),
);
