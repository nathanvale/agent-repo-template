import { describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import { generatedCheckBound, processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();
const skip = ["test", "skip"].join(".");
const suppression =
  "// fallow-ignore-next-line unused-export\nexport const planted = 1;\n";

async function bootstrapRepository(withRemote: boolean): Promise<string> {
  const destination = join(temporaryRoot(), "repo");
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/source",
      "--json",
    ),
    "bootstrap the Fallow gate repository",
  );
  requireSuccess(
    await runIn(destination, ["install", "--frozen-lockfile"], {}),
    "install the Fallow gate repository",
  );
  initRepository(destination);
  const paths = git(
    destination,
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  )
    .split("\0")
    .filter((path) => path !== "");
  git(destination, "add", "--", ...paths);
  git(destination, "commit", "--quiet", "-m", "base");
  if (withRemote)
    git(
      destination,
      "update-ref",
      "refs/remotes/origin/main",
      git(destination, "rev-parse", "HEAD"),
    );
  return destination;
}

async function edit(
  destination: string,
  path: string,
  change: (text: string) => string,
): Promise<void> {
  const file = join(destination, path);
  await writeFile(file, change(await readFile(file, "utf8")));
}

describe("a bootstrapped repository's Fallow gate", () => {
  test(
    "with no remote it passes bun run check, saying once that it compares with HEAD",
    async () => {
      const destination = await bootstrapRepository(false);
      const checked = await runIn(
        destination,
        ["run", "check"],
        gitEnv,
        generatedCheckBound,
      );
      requireSuccess(checked, "check with no remote");
      expect(checked.stderr).toContain("origin/main is missing");
      expect(checked.stderr.split("origin/main is missing")).toHaveLength(2);
    },
    processWatchdog(4, 1),
  );

  test(
    "a planted weakened test fails bun run check",
    async () => {
      const destination = await bootstrapRepository(true);
      await edit(destination, "tests/cli.test.ts", (text) =>
        text
          .replace("\ntest(", `\n${skip}(`)
          .replace('from any folder"', 'from any folder [skip: planted]"'),
      );
      const refused = await runIn(
        destination,
        ["run", "check"],
        gitEnv,
        generatedCheckBound,
      );
      expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).not.toBe(
        0,
      );
      expect(refused.stdout).toContain("weakened-tests");
    },
    processWatchdog(4, 1),
  );

  test(
    "a planted suppression fails bun run check, and the gate itself refuses it",
    async () => {
      const destination = await bootstrapRepository(true);
      await edit(
        destination,
        "src/cli.ts",
        (text) => `${text}\n${suppression}`,
      );
      const refused = await runIn(
        destination,
        ["run", "check"],
        gitEnv,
        generatedCheckBound,
      );
      expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).not.toBe(
        0,
      );
      const gated = await runIn(
        destination,
        ["run", "--silent", "quality:fallow:gate"],
        gitEnv,
      );
      expect(gated.exitCode, `${gated.stderr}${gated.stdout}`).toBe(1);
      expect(gated.stdout).toContain("added-suppression");
    },
    processWatchdog(4, 1),
  );

  test(
    "a stale recorded entry fails the prune check",
    async () => {
      const destination = await bootstrapRepository(true);
      await edit(destination, "recorded-hits/fallow-dead-code.json", (text) =>
        text.replace(
          '"unused_exports": []',
          '"unused_exports": ["unused-export:src/gone.ts:gone"]',
        ),
      );
      const refused = await runIn(
        destination,
        ["run", "--silent", "quality:fallow:prune-check"],
        gitEnv,
      );
      expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).not.toBe(
        0,
      );
    },
    processWatchdog(3),
  );

  test(
    "a recorded hit that grew since the base fails the growth check",
    async () => {
      const destination = await bootstrapRepository(true);
      await writeFile(
        join(destination, "src/extra.ts"),
        "export const unusedExport = 1;\n",
      );
      requireSuccess(
        await runIn(destination, ["run", "quality:fallow:record-hits"], gitEnv),
        "record the new finding",
      );
      commitIn(destination, "record a finding", {
        "src/extra.ts": "export const unusedExport = 1;\n",
        "recorded-hits/fallow-dead-code.json": await readFile(
          join(destination, "recorded-hits/fallow-dead-code.json"),
          "utf8",
        ),
      });
      const refused = await runIn(
        destination,
        ["run", "check:recorded-health-sizes", "--", "--base", "origin/main"],
        gitEnv,
      );
      expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).not.toBe(
        0,
      );
    },
    processWatchdog(4),
  );

  test(
    "the commit hook reports a staged weakened test",
    async () => {
      const destination = await bootstrapRepository(true);
      git(destination, "config", "core.hooksPath", ".githooks");
      await edit(destination, "tests/cli.test.ts", (text) =>
        text.replace("\ntest(", `\n${skip}(`),
      );
      git(destination, "add", "--", "tests/cli.test.ts");
      const refused = await runIn(
        destination,
        ["scripts/check-fallow-gate.ts", "--staged"],
        gitEnv,
      );
      expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(1);
      expect(refused.stdout).toContain("weakened-tests");
      const hook = await readFile(
        join(destination, ".githooks/pre-commit"),
        "utf8",
      );
      expect(hook).toContain("scripts/check-fallow-gate.ts --staged");
    },
    processWatchdog(3),
  );
});
