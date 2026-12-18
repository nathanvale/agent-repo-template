import { expect, test } from "bun:test";
import { decodeStrict } from "../../../scripts/strict-text.ts";
import { commitIn } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  createFixture,
  nestSource,
  recordHitsIn,
  routeSource,
  runScriptDirect,
} from "../../support/recorded-health-sizes-fixture.ts";

test(
  "reads base Fallow settings saved with a leading byte-order mark and still refuses recorded growth",
  async () => {
    const { repo } = await createFixture();
    const settings = decodeStrict(
      await Bun.file(`${repo}/.fallowrc.json`).bytes(),
    );
    if (settings.kind !== "ok") throw settings.cause;
    commitIn(repo, "save the settings with a byte-order mark", {
      ".fallowrc.json": `\uFEFF${settings.text}`,
    });
    const { sha: baseSha } = commitIn(
      repo,
      "record hits under the marked settings",
      await recordHitsIn(repo),
    );
    commitIn(repo, "grow route", {
      "src/commands.ts": `${routeSource(21, 0)}\n${nestSource(false)}`,
    });

    const result = await runScriptDirect(repo, ["--base", baseSha]);
    expect(result.exit, result.stderr).toBe(1);
    expect(result.stderr).not.toContain("is not valid settings syntax");
    expect(result.stderr).toContain("src/commands.ts function route");
    expect(result.stderr).toContain("cyclomatic complexity 21 to 22");
  },
  processWatchdog(3),
);
