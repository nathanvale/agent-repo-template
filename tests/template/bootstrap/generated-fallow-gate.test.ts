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
import { processWatchdog } from "../../support/process.ts";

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
      const checked = await runIn(destination, ["run", "check"], gitEnv);
      requireSuccess(checked, "check with no remote");
      expect(checked.stderr).toContain("origin/main is missing");
      expect(checked.stderr.split("origin/main is missing")).toHaveLength(2);
    },
    processWatchdog(4),
  );

  test(
    "a planted weakened test fails bun run check",
    async () => {
      const destination = await bootstrapRepository(true);
      await edit(destination, "tests/cli.test.ts", (text) =>
        text.replace("\ntest(", `\n${skip}(`),
      );
      const refused = await runIn(destination, ["run", "check"], gitEnv);
      expect(refused.exitCode).not.toBe(0);
      expect(refused.stdout).toContain("weakened-tests");
    },
    processWatchdog(4),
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
      const refused = await runIn(destination, ["run", "check"], gitEnv);
      expect(refused.exitCode).not.toBe(0);
      const gated = await runIn(
        destination,
        ["run", "--silent", "quality:fallow:gate"],
        gitEnv,
      );
      expect(gated.exitCode).toBe(1);
      expect(gated.stdout).toContain("added-suppression");
    },
    processWatchdog(4),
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
      expect(refused.exitCode).not.toBe(0);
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
        [
          "run",
          "--silent",
          "quality:fallow",
          "--",
          "--fail-on-baseline-growth",
          "--baseline-base",
          "origin/main",
        ],
        gitEnv,
      );
      expect(refused.exitCode).not.toBe(0);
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
      expect(refused.exitCode).toBe(1);
      expect(refused.stdout).toContain("weakened-tests");
      const hook = await readFile(
        join(destination, ".githooks/pre-commit"),
        "utf8",
      );
      expect(hook).toContain("scripts/check-fallow-gate.ts --staged");
    },
    processWatchdog(3),
  );

  test(
    "a partial type-aware export makes quality:fallow and the staged gate name the symbol and its repair across all three partial refusals",
    async () => {
      const destination = await bootstrapRepository(true);
      await writeFile(
        join(destination, "src/dynamic-export.ts"),
        [
          "export const retainedDynamicSymbol = 1;",
          "export async function loadDynamic(name: string): Promise<unknown> {",
          "  return import(name);",
          "}",
          "",
        ].join("\n"),
      );
      await edit(
        destination,
        "src/cli.ts",
        (text) =>
          `${text}\nimport { loadDynamic } from "./dynamic-export.ts";\nvoid loadDynamic;\n`,
      );
      git(destination, "add", "--", "src/dynamic-export.ts", "src/cli.ts");

      const expectedSubjectLine =
        "src/dynamic-export.ts:1 retainedDynamicSymbol: dynamic-behavior. retainedDynamicSymbol is retained because dynamic runtime behavior makes deletion unsafe in tsconfig.json.";
      const expectedRepair =
        "Repair: use the export or stop exporting it, then run the check again.";
      const expectedDoNotRegenerate =
        "Do not regenerate the recorded hits for this refusal: that records the finding instead of fixing it.";

      const full = await runIn(
        destination,
        ["run", "--silent", "quality:fallow"],
        gitEnv,
      );
      expect(full.exitCode).toBe(2);
      expect(full.stdout).toContain(
        "baseline analysis identity is incompatible in: completeness",
      );
      expect(full.stderr).toContain(expectedSubjectLine);
      expect(full.stderr).toContain(expectedRepair);
      expect(full.stderr).toContain(expectedDoNotRegenerate);

      const staged = await runIn(
        destination,
        ["scripts/check-fallow-gate.ts", "--staged"],
        gitEnv,
      );
      expect(staged.exitCode).toBe(2);
      expect(staged.stderr).toContain(
        "baseline analysis identity is incompatible in: completeness",
      );
      expect(staged.stderr).toContain(expectedSubjectLine);
      expect(staged.stderr).toContain(expectedRepair);
      expect(staged.stderr).toContain(expectedDoNotRegenerate);
      expect(staged.stderr.indexOf(expectedSubjectLine)).toBeLessThan(
        staged.stderr.indexOf("Regenerate it with:"),
      );
      expect(staged.stderr.indexOf(expectedDoNotRegenerate)).toBeLessThan(
        staged.stderr.indexOf("Regenerate it with:"),
      );

      const unstagedGate = await runIn(
        destination,
        ["run", "--silent", "quality:fallow:gate"],
        gitEnv,
      );
      expect(unstagedGate.exitCode).toBe(2);
      expect(unstagedGate.stdout).toContain(
        "baseline analysis identity is incompatible in: completeness",
      );
      expect(unstagedGate.stderr).toContain(expectedSubjectLine);
      expect(unstagedGate.stderr).toContain(expectedRepair);
      expect(unstagedGate.stderr).toContain(expectedDoNotRegenerate);

      await runIn(
        destination,
        [
          "x",
          "fallow",
          "dead-code",
          "--type-aware",
          "--save-baseline",
          "recorded-hits/fallow-dead-code.json",
        ],
        gitEnv,
      );
      git(destination, "add", "--", "recorded-hits/fallow-dead-code.json");

      const capabilitiesFull = await runIn(
        destination,
        ["run", "--silent", "quality:fallow"],
        gitEnv,
      );
      expect(capabilitiesFull.exitCode).toBe(2);
      expect(capabilitiesFull.stdout).toContain(
        "baseline analysis identity is incompatible in: capabilities",
      );
      expect(capabilitiesFull.stderr).toContain(expectedSubjectLine);
      expect(capabilitiesFull.stderr).toContain(expectedRepair);
      expect(capabilitiesFull.stderr).toContain(expectedDoNotRegenerate);

      const capabilitiesStaged = await runIn(
        destination,
        ["scripts/check-fallow-gate.ts", "--staged"],
        gitEnv,
      );
      expect(capabilitiesStaged.exitCode).toBe(2);
      expect(capabilitiesStaged.stderr).toContain(
        "baseline analysis identity is incompatible in: capabilities",
      );
      expect(capabilitiesStaged.stderr).toContain(expectedSubjectLine);
      expect(capabilitiesStaged.stderr).toContain(expectedRepair);
      expect(capabilitiesStaged.stderr).toContain(expectedDoNotRegenerate);
      expect(
        capabilitiesStaged.stderr.indexOf(expectedSubjectLine),
      ).toBeLessThan(capabilitiesStaged.stderr.indexOf("Regenerate it with:"));

      await runIn(destination, ["run", "quality:fallow:record-hits"], gitEnv);

      const gateFailed = await runIn(
        destination,
        ["run", "--silent", "quality:fallow"],
        gitEnv,
      );
      expect(gateFailed.exitCode).toBe(1);
      expect(gateFailed.stdout).toContain('"type-aware-require"');
      expect(gateFailed.stderr).toContain("gate type-aware-require failed");
      expect(gateFailed.stderr).toContain(expectedSubjectLine);
      expect(gateFailed.stderr).toContain(expectedRepair);
      expect(gateFailed.stderr).toContain(expectedDoNotRegenerate);
      expect(gateFailed.stderr.indexOf(expectedSubjectLine)).toBeLessThan(
        gateFailed.stderr.indexOf("gate type-aware-require failed"),
      );
    },
    processWatchdog(6),
  );
});
