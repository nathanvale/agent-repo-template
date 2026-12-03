import { expect, test } from "bun:test";
import { commitIn } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import {
  createFixture,
  runScriptDirect,
} from "../../support/recorded-health-sizes-fixture.ts";

test(
  "reads a health list that Fallow 3.52.0 saved with file_lines_categories, and still refuses any other unknown key",
  async () => {
    const { repo, baseSha } = await createFixture({
      eslintSuppressions: "{}\n",
    });
    const health = (extra: object) =>
      JSON.stringify({
        kind: "health",
        finding_counts: {},
        identity_finding_counts: {},
        runtime_coverage_findings: [],
        target_keys: [],
        ...extra,
      });
    commitIn(repo, "Fallow 3.52.0 health list", {
      "recorded-hits/fallow-health.json": health({
        file_lines_categories: true,
      }),
    });
    expect((await runScriptDirect(repo, ["--base", baseSha])).exit).toBe(0);

    commitIn(repo, "an unknown key", {
      "recorded-hits/fallow-health.json": health({ unknown_key: true }),
    });
    const refused = await runScriptDirect(repo, ["--base", baseSha]);
    expect(refused.exit).toBe(2);
    expect(refused.stderr).toContain("file_lines_categories?");
    expect(refused.stderr).toContain("is not");
  },
  processWatchdog(2),
);
