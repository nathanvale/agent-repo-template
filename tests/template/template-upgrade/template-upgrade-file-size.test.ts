import { expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  ROOT,
  requireSuccess,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { commitIn, git, gitOutput } from "../../support/git-fixture.ts";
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
const fileSizeList = "recorded-hits/file-size.json";

async function applyUpgrade(
  templateClone: string,
  targetCommit: string,
  repository: string,
) {
  const env = templateUpgradeEnv();
  const stdout = captureStream(process.stdout);
  const stderr = captureStream(process.stderr);
  const applied = await invokeTemplateUpgradeMain(
    stdout,
    stderr,
    ["apply", "--repository", repository, "--to", targetCommit, "--json"],
    { templateRoot: templateClone, env },
  );
  return { applied, env };
}

test(
  "upgrade apply records a pre-existing 6001-token file and declines if it later grows to 6100 tokens",
  async () => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "big-file-repo",
    );
    commitIn(repository, "add oversized doc before upgrade", {
      "docs/big.md": `# Big\n\n${token.repeat(5_997).trimEnd()}\n`,
    });
    const repositoryHead = git(repository, "rev-parse", "HEAD");

    const { applied, env } = await applyUpgrade(
      templateClone,
      targetCommit,
      repository,
    );
    if (applied.exitCode !== 0)
      throw new Error(applied.stdout || applied.stderr);
    const result = JSON.parse(applied.stdout) as {
      status: string;
      branch: string;
    };
    expect(result.status).toBe("applied");

    git(repository, "checkout", "--quiet", result.branch);
    const recorded = JSON.parse(
      readFileSync(join(repository, fileSizeList), "utf8"),
    ) as Record<string, Record<string, unknown>>;
    const entry = recorded["docs/big.md"];
    expect(entry).toBeDefined();
    expect(entry?.lifetime).toBe("temporary");
    expect(entry?.tokens).toBe(6_001);
    expect(entry?.reason).toEqual(
      expect.stringContaining(targetCommit.slice(0, 7)),
    );
    expect(entry !== undefined && Object.hasOwn(entry, "approved")).toBe(false);

    rmSync(join(repository, "node_modules"), { force: true, recursive: true });
    requireSuccess(
      await runIn(repository, ["install", "--frozen-lockfile"], env),
      "install upgraded dependencies on branch",
    );
    requireSuccess(
      await runIn(repository, ["run", "check"], env),
      "upgraded check passes with recorded base oversized file",
    );
    requireSuccess(
      await runIn(
        repository,
        ["run", "check:names", "--against", repositoryHead],
        env,
      ),
      "check:names admits base oversized file without approved",
    );

    write(repository, "docs/big.md", token.repeat(6_100));
    const grown = await runIn(repository, ["run", "check:file-size"], env);
    expect(grown.exitCode).toBe(1);
    expect(grown.stderr).toContain('"docs/big.md"');
    expect(grown.stderr).toContain("6100");
    expect(grown.stderr).toContain("6001");
  },
  processWatchdog(12),
);

test(
  "upgrade apply declines a file that was under the limit at base and grows past 5000 tokens in the upgrade",
  async () => {
    const { templateClone } = cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "grown-file-repo",
    );
    commitIn(templateClone, "grow template file past limit", {
      "generated-repository/changeset/README.md": token.repeat(5_001),
    });
    const targetCommit = git(templateClone, "rev-parse", "HEAD");

    const { applied } = await applyUpgrade(
      templateClone,
      targetCommit,
      repository,
    );
    expect(applied.exitCode).toBe(1);
    const result = JSON.parse(applied.stdout) as {
      status: string;
      worktree: string;
      checkCommandOutput: string;
    };
    expect(result.status).toBe("check-failed");
    expect(result.checkCommandOutput).toContain('".changeset/README.md"');
    const recorded = JSON.parse(
      readFileSync(join(result.worktree, fileSizeList), "utf8"),
    ) as Record<string, unknown>;
    expect(Object.hasOwn(recorded, ".changeset/README.md")).toBe(false);
  },
  processWatchdog(12),
);

test(
  "upgrade apply declines a new file over 5000 tokens added in the upgrade without recording it",
  async () => {
    const { templateClone } = cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "new-oversized-repo",
    );
    commitIn(templateClone, "add new oversized file in template", {
      "generated-repository/settings/docs/new-oversized.md":
        token.repeat(5_001),
    });
    const targetCommit = git(templateClone, "rev-parse", "HEAD");

    const { applied } = await applyUpgrade(
      templateClone,
      targetCommit,
      repository,
    );
    expect(applied.exitCode).toBe(1);
    const output = applied.stdout || applied.stderr;
    expect(output).toContain("docs/new-oversized.md");
    const worktree = join(
      repository,
      ".worktrees",
      `template-upgrade-${targetCommit.slice(0, 7)}`,
    );
    const recorded = JSON.parse(
      readFileSync(join(worktree, fileSizeList), "utf8"),
    ) as Record<string, unknown>;
    expect(Object.hasOwn(recorded, "docs/new-oversized.md")).toBe(false);
  },
  processWatchdog(12),
);

test(
  "upgrade apply leaves the file-size recorded list unchanged when no file is over the limit",
  async () => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "clean-file-size-repo",
    );

    const { applied } = await applyUpgrade(
      templateClone,
      targetCommit,
      repository,
    );
    if (applied.exitCode !== 0)
      throw new Error(applied.stdout || applied.stderr);
    const result = JSON.parse(applied.stdout) as {
      status: string;
      branch: string;
    };
    expect(result.status).toBe("applied");
    expect(
      gitOutput(repository, "show", `${result.branch}:${fileSizeList}`),
    ).toBe(
      readFileSync(
        join(
          ROOT,
          "generated-repository/settings/recorded-hits/file-size.json",
        ),
        "utf8",
      ),
    );
  },
  processWatchdog(12),
);
