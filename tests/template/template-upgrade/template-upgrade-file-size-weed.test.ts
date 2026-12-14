import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fileSizeRecordedHitsFile,
  runFileSizeCheck,
} from "../../../scripts/check-file-size.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { git } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  invokeTemplateUpgradeMain,
  templateUpgradeEnv,
} from "../../support/template-upgrade-fixture.ts";

const folder = ownedFolders();
const captureStream = streamWrites();
const token = " x";

function oversizedMarkdown(heading: string): string {
  return `# ${heading}\n\n${token.repeat(5_997).trimEnd()}\n`;
}

test(
  "template upgrade prunes a stale shipped temporary file-size entry when the file drops under the limit, while keeping repo-owned, standing, and still-oversized entries",
  async () => {
    const { templateClone } = cloneTemplateAtHead(folder);
    const shippedListPath = join(
      templateClone,
      "generated-repository/settings",
      fileSizeRecordedHitsFile,
    );
    const shrunkSource = join(
      templateClone,
      "generated-repository/changeset/README.md",
    );
    const shrunkOriginal = readFileSync(shrunkSource, "utf8");
    const stillBigSource = join(templateClone, "CLAUDE.md");
    const baseList = JSON.parse(
      readFileSync(shippedListPath, "utf8"),
    ) as Record<string, unknown>;

    writeFileSync(shrunkSource, oversizedMarkdown("Changesets"));
    writeFileSync(stillBigSource, oversizedMarkdown("Claude"));
    writeFileSync(
      shippedListPath,
      `${JSON.stringify(
        {
          ...baseList,
          ".changeset/README.md": {
            lifetime: "temporary",
            reason: "shipped over limit at base",
            tokens: 6_050,
            approved: "fixture base approval",
          },
          "CLAUDE.md": {
            lifetime: "temporary",
            reason: "still over limit at target",
            tokens: 6_050,
            approved: "fixture base approval",
          },
        },
        null,
        2,
      )}\n`,
    );
    git(
      templateClone,
      "add",
      "--",
      "generated-repository/changeset/README.md",
      "CLAUDE.md",
      `generated-repository/settings/${fileSizeRecordedHitsFile}`,
    );
    git(
      templateClone,
      "commit",
      "--quiet",
      "-m",
      "fixture base: shipped docs oversized",
    );
    const baseCommit = git(templateClone, "rev-parse", "HEAD");

    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "prune-file-size-repo",
    );

    const repoListPath = join(repository, fileSizeRecordedHitsFile);
    const repoList = JSON.parse(readFileSync(repoListPath, "utf8")) as Record<
      string,
      unknown
    >;
    mkdirSync(join(repository, "docs"), { recursive: true });
    writeFileSync(
      join(repository, "docs/repo-owned-big.md"),
      oversizedMarkdown("Repo Owned"),
    );
    writeFileSync(
      repoListPath,
      `${JSON.stringify(
        {
          ...repoList,
          "docs/repo-owned-big.md": {
            lifetime: "temporary",
            reason: "repository owned oversized doc",
            tokens: 6_050,
          },
          "recorded-hits/fallow-health.json": {
            lifetime: "standing",
            reason: "standing file-size entry",
          },
        },
        null,
        2,
      )}\n`,
    );
    git(
      repository,
      "add",
      "--",
      "docs/repo-owned-big.md",
      fileSizeRecordedHitsFile,
    );
    git(
      repository,
      "commit",
      "--quiet",
      "-m",
      "add repo-owned oversized and standing entries",
    );

    writeFileSync(shrunkSource, shrunkOriginal);
    writeFileSync(shippedListPath, `${JSON.stringify(baseList, null, 2)}\n`);
    git(
      templateClone,
      "add",
      "--",
      "generated-repository/changeset/README.md",
      `generated-repository/settings/${fileSizeRecordedHitsFile}`,
    );
    git(
      templateClone,
      "commit",
      "--quiet",
      "-m",
      "fixture target: shrink changeset README under limit and drop both shipped entries",
    );
    const targetCommit = git(templateClone, "rev-parse", "HEAD");

    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const applied = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["apply", "--repository", repository, "--to", targetCommit, "--json"],
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    expect(applied.exitCode, `${applied.stderr}${applied.stdout}`).toBe(0);

    const branch = `template-upgrade/${baseCommit.slice(0, 7)}-${targetCommit.slice(0, 7)}`;
    const upgradedListText = git(
      repository,
      "show",
      `${branch}:${fileSizeRecordedHitsFile}`,
    );
    const upgradedList = JSON.parse(upgradedListText) as Record<
      string,
      unknown
    >;
    expect(Object.hasOwn(upgradedList, ".changeset/README.md")).toBe(false);
    expect(Object.hasOwn(upgradedList, "CLAUDE.md")).toBe(true);
    expect(Object.hasOwn(upgradedList, "docs/repo-owned-big.md")).toBe(true);
    expect(
      Object.hasOwn(upgradedList, "recorded-hits/fallow-health.json"),
    ).toBe(true);

    git(repository, "checkout", "--quiet", branch);
    const checked = runFileSizeCheck([], repository);
    expect(checked.code, `${checked.stdout}${checked.stderr}`).toBe(0);
  },
  processWatchdog(12),
);

test(
  "template upgrade fails closed when the base template's shipped file-size hit list is corrupt JSON",
  async () => {
    const { templateClone } = cloneTemplateAtHead(folder);
    const shippedListPath = join(
      templateClone,
      "generated-repository/settings",
      fileSizeRecordedHitsFile,
    );
    const validTargetList = readFileSync(shippedListPath, "utf8");

    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      git(templateClone, "rev-parse", "HEAD"),
      "corrupt-base-file-size-repo",
    );

    writeFileSync(shippedListPath, "{ not valid json\n");
    git(
      templateClone,
      "add",
      "--",
      `generated-repository/settings/${fileSizeRecordedHitsFile}`,
    );
    git(
      templateClone,
      "commit",
      "--quiet",
      "-m",
      "fixture base: corrupt shipped file-size hit list",
    );
    const corruptBaseCommit = git(templateClone, "rev-parse", "HEAD");

    const stampPath = join(repository, ".template.json");
    const stamp = JSON.parse(readFileSync(stampPath, "utf8")) as Record<
      string,
      unknown
    >;
    writeFileSync(
      stampPath,
      `${JSON.stringify({ ...stamp, templateRevision: corruptBaseCommit }, null, 2)}\n`,
    );
    git(repository, "add", "--", ".template.json");
    git(repository, "commit", "--quiet", "-m", "point stamp at corrupt base");

    writeFileSync(shippedListPath, validTargetList);
    git(
      templateClone,
      "add",
      "--",
      `generated-repository/settings/${fileSizeRecordedHitsFile}`,
    );
    git(
      templateClone,
      "commit",
      "--quiet",
      "-m",
      "fixture target: valid shipped file-size hit list",
    );
    const targetCommit = git(templateClone, "rev-parse", "HEAD");

    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const applied = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["apply", "--repository", repository, "--to", targetCommit, "--json"],
      { templateRoot: templateClone, env: templateUpgradeEnv() },
    );
    expect(applied.exitCode, `${applied.stderr}${applied.stdout}`).not.toBe(0);
    expect(`${applied.stderr}${applied.stdout}`).toContain("is not valid JSON");
  },
  processWatchdog(12),
);
