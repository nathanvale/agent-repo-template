import { expect, test } from "bun:test";
import { findPathsNaming } from "../../../src/source-layout/source-layout.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { timed, whileGitHangs } from "../../support/hung-git.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();
const bound = 10_000;

test(
  "paths:naming stops a git that never answers at its bound and names the git command, the bound and the checkout",
  async () => {
    const root = folder("source-layout-git-bound-");
    const { value, milliseconds } = await whileGitHangs(
      folder("source-layout-git-bound-bin-"),
      () => timed(() => findPathsNaming(root, "src/old-thing.ts")),
    );
    expect(value).toEqual({
      kind: "git-failed",
      detail: `signal SIGKILL: git grep did not finish within ${bound} ms in ${root}; run it by hand there to see where it waits`,
    });
    expect(milliseconds).toBeLessThan(bound + 3_000);
  },
  processWatchdog(1),
);
