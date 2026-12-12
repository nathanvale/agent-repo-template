import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CliError } from "../../../src/shared/cli-error.ts";
import { recordBaseFileSizeHits } from "../../../src/template-upgrade/recorded-hits/file-size.ts";
import {
  ROOT,
  requireSuccess,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  gitOutput,
  initRepository,
} from "../../support/git-fixture.ts";
import { generatedCheckBound, processWatchdog } from "../../support/process.ts";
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
  extraArgs: readonly string[] = ["--json"],
) {
  const env = templateUpgradeEnv();
  const stdout = captureStream(process.stdout);
  const stderr = captureStream(process.stderr);
  const applied = await invokeTemplateUpgradeMain(
    stdout,
    stderr,
    ["apply", "--repository", repository, "--to", targetCommit, ...extraArgs],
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
    expect(Object.hasOwn(entry ?? {}, "approved")).toBe(false);

    rmSync(join(repository, "node_modules"), { force: true, recursive: true });
    requireSuccess(
      await runIn(repository, ["install", "--frozen-lockfile"], env),
      "install upgraded dependencies on branch",
    );
    requireSuccess(
      await runIn(repository, ["run", "check"], env, generatedCheckBound),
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
    expect(grown.exitCode, `${grown.stderr}${grown.stdout}`).toBe(1);
    expect(grown.stderr).toContain('"docs/big.md"');
    expect(grown.stderr).toContain("6100");
    expect(grown.stderr).toContain("6001");
  },
  processWatchdog(12, 1),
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
    expect(applied.exitCode, `${applied.stderr}${applied.stdout}`).toBe(1);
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
    expect(applied.exitCode, `${applied.stderr}${applied.stdout}`).toBe(1);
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

test(
  "upgrade apply to a target whose shipped file-size hits lack an entry adds no such entry even when the running checkout has it",
  async () => {
    const { templateClone } = cloneTemplateAtHead(folder);
    commitIn(templateClone, "add running-checkout shipped file-size hit", {
      [`generated-repository/settings/${fileSizeList}`]: `${JSON.stringify(
        {
          "config/template-rules.mjs": {
            lifetime: "temporary",
            reason: "fixture running-checkout hit",
            tokens: 5434,
            approved: "fixture approval",
          },
        },
        null,
        2,
      )}\n`,
    });
    const runningCheckoutHits = JSON.parse(
      readFileSync(
        join(templateClone, "generated-repository/settings", fileSizeList),
        "utf8",
      ),
    ) as Record<string, unknown>;
    expect(
      Object.hasOwn(runningCheckoutHits, "config/template-rules.mjs"),
    ).toBe(true);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const targetCommit = git(templateClone, "rev-parse", "f864c074");
    const targetShippedText = gitOutput(
      templateClone,
      "show",
      `${targetCommit}:generated-repository/settings/${fileSizeList}`,
    );
    expect(
      Object.hasOwn(
        JSON.parse(targetShippedText) as Record<string, unknown>,
        "config/template-rules.mjs",
      ),
    ).toBe(false);

    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "older-target-file-size-repo",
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

    const recorded = JSON.parse(
      gitOutput(repository, "show", `${result.branch}:${fileSizeList}`),
    ) as Record<string, unknown>;
    expect(Object.hasOwn(recorded, "config/template-rules.mjs")).toBe(false);
    expect(recorded).toEqual(
      JSON.parse(targetShippedText) as Record<string, unknown>,
    );
  },
  processWatchdog(12),
);

test(
  "upgrade apply carries a shipped file-size hit from the target commit",
  async () => {
    const { templateClone } = cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "shipped-hit-carry-repo",
    );
    commitIn(repository, "add repository-owned oversized doc and legacy list", {
      "docs/big.md": `# Big\n\n${token.repeat(5_997).trimEnd()}\n`,
      "scripts/file-size-recorded-hits.json": `${JSON.stringify(
        {
          "docs/big.md": {
            lifetime: "temporary",
            reason: "pre-existing repository oversized doc",
            tokens: 6_001,
          },
        },
        null,
        2,
      )}\n`,
    });

    const currentShipped = JSON.parse(
      readFileSync(
        join(templateClone, "generated-repository/settings", fileSizeList),
        "utf8",
      ),
    ) as Record<string, unknown>;
    const shippedEntry = {
      lifetime: "temporary",
      reason: "shipped over the limit at target commit",
      tokens: 6_001,
      approved: "test target commit approved exception",
    };
    commitIn(templateClone, "add shipped oversized changeset doc and hit", {
      "generated-repository/changeset/README.md": `# Big\n\n${token.repeat(5_997).trimEnd()}\n`,
      [`generated-repository/settings/${fileSizeList}`]: `${JSON.stringify(
        { ...currentShipped, ".changeset/README.md": shippedEntry },
        null,
        2,
      )}\n`,
    });
    const targetCommit = git(templateClone, "rev-parse", "HEAD");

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

    const recorded = JSON.parse(
      gitOutput(repository, "show", `${result.branch}:${fileSizeList}`),
    ) as Record<string, unknown>;
    expect(recorded[".changeset/README.md"]).toEqual(shippedEntry);
    expect(recorded["docs/big.md"]).toBeDefined();
  },
  processWatchdog(12),
);

test(
  "upgrade apply refuses a malformed shipped file-size list at the target commit with its path and Repair",
  async () => {
    const { templateClone } = cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "f864c074");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "malformed-shipped-file-size-repo",
    );

    commitIn(templateClone, "break shipped file-size hits JSON", {
      [`generated-repository/settings/${fileSizeList}`]: "{bad json\n",
    });
    const targetCommit = git(templateClone, "rev-parse", "HEAD");

    const { applied } = await applyUpgrade(
      templateClone,
      targetCommit,
      repository,
      [],
    );
    expect(applied.exitCode, `${applied.stderr}${applied.stdout}`).not.toBe(0);
    expect(applied.stderr).toContain(
      `generated-repository/settings/${fileSizeList}`,
    );
    expect(applied.stderr).toContain("Repair:");
  },
  processWatchdog(12),
);

test("recordBaseFileSizeHits refuses every malformed shipped file-size payload at targetCommit", () => {
  const shippedPath = `generated-repository/settings/${fileSizeList}`;
  const encode = (text: string) => new TextEncoder().encode(text);
  const cases: readonly [string, Uint8Array, string][] = [
    ["invalid UTF-8", new Uint8Array([0xff, 0xfe]), "invalid_utf8"],
    ["invalid JSON", encode("{bad json\n"), "template_file_size_hits_invalid"],
    ["JSON array", encode("[]\n"), "template_file_size_hits_invalid"],
    ["JSON null", encode("null\n"), "template_file_size_hits_invalid"],
    ["JSON string", encode('"text"\n'), "template_file_size_hits_invalid"],
    ["JSON number", encode("42\n"), "template_file_size_hits_invalid"],
    ["JSON boolean", encode("true\n"), "template_file_size_hits_invalid"],
  ];

  const templateRepo = folder("malformed-template-");
  initRepository(templateRepo);
  const repo = folder("malformed-worktree-");
  initRepository(repo);
  commitIn(repo, "initial", { [fileSizeList]: "{}\n" });
  const repoHead = git(repo, "rev-parse", "HEAD");

  for (const [label, bytes, code] of cases) {
    const fullShipped = join(templateRepo, shippedPath);
    mkdirSync(dirname(fullShipped), { recursive: true });
    writeFileSync(fullShipped, bytes);
    git(templateRepo, "add", "--", shippedPath);
    git(templateRepo, "commit", "--quiet", "-m", `write ${label}`);
    const targetCommit = git(templateRepo, "rev-parse", "HEAD");

    let caught: unknown;
    try {
      recordBaseFileSizeHits({
        worktree: repo,
        templateRoot: templateRepo,
        repository: repo,
        repositoryHead: repoHead,
        targetCommit,
        env: { ...process.env, ...gitEnv },
        markPath: join(repo, ".git", `mark-${label.replaceAll(" ", "-")}`),
        format: () => {},
      });
    } catch (error) {
      caught = error;
    }
    expect(caught, label).toBeInstanceOf(CliError);
    if (caught instanceof CliError) {
      expect(caught.code, label).toBe(code);
      expect(caught.message, label).toContain(shippedPath);
      expect(caught.repair.length, label).toBeGreaterThan(0);
    }
  }
});

test("recordBaseFileSizeHits adds no shipped hits when targetCommit has no shipped file-size list", () => {
  const templateRepo = folder("missing-shipped-template-");
  initRepository(templateRepo);
  commitIn(templateRepo, "initial without shipped file-size list", {
    "README.md": "# Template\n",
  });
  const targetCommit = git(templateRepo, "rev-parse", "HEAD");

  const repo = folder("missing-shipped-worktree-");
  initRepository(repo);
  commitIn(repo, "initial", { [fileSizeList]: "{}\n" });
  const repoHead = git(repo, "rev-parse", "HEAD");

  recordBaseFileSizeHits({
    worktree: repo,
    templateRoot: templateRepo,
    repository: repo,
    repositoryHead: repoHead,
    targetCommit,
    env: { ...process.env, ...gitEnv },
    markPath: join(repo, ".git", "mark-missing-shipped"),
    format: () => {},
  });

  expect(readFileSync(join(repo, fileSizeList), "utf8")).toBe("{}\n");
});
