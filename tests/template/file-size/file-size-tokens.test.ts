import { afterEach, expect, test } from "bun:test";
import { runFileSizeCheck } from "../../../scripts/check-file-size.ts";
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
  "an entry without tokens is declined with a repair line naming tokens",
  async () => {
    const tree = await fixtureRepository();
    write(
      tree,
      recordedHits,
      JSON.stringify({
        "docs/big.md": {
          lifetime: "standing",
          reason: "Pre-existing oversized document.",
        },
      }),
    );

    const result = checkInProcess(tree);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain('"docs/big.md"');
    expect(result.stderr).toContain("tokens");
    expect(result.stderr).toContain("Repair:");
  },
  processWatchdog(5),
);

test(
  "a recorded file that grows above its recorded tokens is declined naming the file and both sizes",
  async () => {
    const tree = await fixtureRepository();
    const target = "docs/big.md";
    write(
      tree,
      recordedHits,
      JSON.stringify({
        [target]: {
          lifetime: "standing",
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
    expect(grown.code).toBe(1);
    expect(grown.stderr).toContain(`"${target}"`);
    expect(grown.stderr).toContain("6100");
    expect(grown.stderr).toContain("6001");
  },
  processWatchdog(5),
);
