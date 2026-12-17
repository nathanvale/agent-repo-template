import {
  ROOT,
  runIn,
  requireSuccess,
} from "../../support/bootstrap-cli-fixture.ts";
import { commitIn, git, gitOutput } from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";
import { streamWrites } from "../../support/stream-writes.ts";
import {
  bootstrapGeneratedRepository,
  cloneTemplateAtHead,
  templateUpgradeEnv,
  invokeTemplateUpgradeMain,
} from "../../support/template-upgrade-fixture.ts";
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { glossaryBlock } from "../../../scripts/check-standards-block.ts";
import { markedBlockOf } from "../../../scripts/marked-block.ts";
import { readGlossaryFrom } from "../../../scripts/repository-glossary.ts";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade/merge/merge.ts";
import { planGlossaryContractRefusals } from "../../../src/template-upgrade/recorded-hits/names.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const folder = ownedFolders();

function readGlossaryProblems(worktree: string): readonly string[] {
  try {
    readGlossaryFrom((path) => {
      const fullPath = join(worktree, path);
      return existsSync(fullPath) ? readFileSync(fullPath, "utf8") : undefined;
    });
    return [];
  } catch (error) {
    if (error instanceof Error && error.message.includes("Repair:")) {
      return error.message.split("\n").filter((line) => line.trim() !== "");
    }
    throw error;
  }
}
const captureStream = streamWrites();

test.each([true, false])(
  "upgrade adds absent starter glossaries and preserves present owner glossaries: %p",
  async (present) => {
    const oldTree = folder("glossary-old-");
    const newTree = folder("glossary-new-");
    const repository = folder("glossary-repository-");
    const owner = "# Owner glossary\n\n**Domain**:\nOwner's word.\n";
    for (const file of ["GLOSSARY.md", "GLOSSARY-MAP.md"]) {
      write(newTree, file, "# Starter glossary\n");
      if (present) write(repository, file, owner);
    }
    const rows = await mergeTemplateUpgradeTrees(oldTree, newTree, repository);
    expect(rows.some(({ outcome }) => outcome.startsWith("conflict"))).toBe(
      false,
    );
    for (const file of ["GLOSSARY.md", "GLOSSARY-MAP.md"])
      expect(readFileSync(join(repository, file), "utf8")).toBe(
        present ? owner : "# Starter glossary\n",
      );
  },
);

test.each([true, false])(
  "upgrade apply checks a repository with pre-existing names, keeps its glossary and adds the glossary block: %p",
  async (present) => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "glossary-repo",
    );
    const owner = "# Owner glossary\n\n**Domain**:\nOwner's word.\n";
    const map = "# Glossary map\n\n[Owner](GLOSSARY.md)\n";
    commitIn(repository, "owner names before upgrade", {
      "src/zorb.ts": "export const zorb = 1;\n",
      "src/commands.ts":
        readFileSync(join(repository, "src/commands.ts"), "utf8") +
        '\nimport { zorb } from "./zorb.ts";\nvoid zorb;\n',
      ...(present ? { "GLOSSARY.md": owner, "GLOSSARY-MAP.md": map } : {}),
    });
    const repositoryHead = git(repository, "rev-parse", "HEAD");
    const env = {
      ...templateUpgradeEnv(),
      BUN_INSTALL_CACHE_DIR: folder("glossary-install-"),
    };
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);
    const applied = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["apply", "--repository", repository, "--to", targetCommit, "--json"],
      { templateRoot: templateClone, env },
    );
    if (applied.exitCode !== 0)
      throw new Error(
        (
          JSON.parse(applied.stdout || applied.stderr) as {
            checkCommandOutput?: string;
          }
        ).checkCommandOutput ??
          (applied.stdout || applied.stderr),
      );
    expect({
      exit: applied.exitCode,
      output: applied.stdout,
      error: applied.stderr,
    }).toMatchObject({ exit: 0 });
    const result = JSON.parse(applied.stdout) as { branch: string };
    git(repository, "checkout", "--quiet", result.branch);
    requireSuccess(
      await runIn(
        repository,
        ["run", "check:names", "--against", repositoryHead],
        env,
      ),
      "upgrade names check admits existing names",
    );
    const starter = readFileSync(
      join(ROOT, "generated-repository/settings/GLOSSARY.md"),
      "utf8",
    );
    expect(gitOutput(repository, "show", `${result.branch}:GLOSSARY.md`)).toBe(
      present
        ? `${owner}\n${markedBlockOf(starter, glossaryBlock.block)}\n`
        : starter,
    );
    expect(
      gitOutput(repository, "show", `${result.branch}:GLOSSARY-MAP.md`),
    ).toBe(
      present
        ? map
        : readFileSync(
            join(ROOT, "generated-repository/settings/GLOSSARY-MAP.md"),
            "utf8",
          ),
    );
  },
  processWatchdog(6),
);

test(
  "upgrade plan predicts glossary contract refusals word for word with apply and predicts nothing extra when links are valid",
  async () => {
    const { templateClone, baseCommit: targetCommit } =
      cloneTemplateAtHead(folder);
    const baseCommit = git(templateClone, "rev-parse", "0ae08dce");
    const repository = await bootstrapGeneratedRepository(
      folder,
      templateClone,
      baseCommit,
      "glossary-plan-refusal-repo",
    );
    const rootGlossary = "# Root glossary\n\n**Catalog**:\nRoot domain term.\n";
    const packageGlossary =
      "# Package glossary\n\n**Widget**:\nPackage domain term.\n";
    const codeSpanMap = [
      "# Glossary map",
      "",
      "Each context has one glossary.",
      "",
      "| Context | Glossary | Owns |",
      "| --- | --- | --- |",
      "| sample-kit | `packages/sample-kit/GLOSSARY.md` | Package words. |",
      "| Root | `GLOSSARY.md` | Repository words. |",
      "",
    ].join("\n");
    commitIn(repository, "add glossary map with code-span paths", {
      "GLOSSARY.md": rootGlossary,
      "packages/sample-kit/GLOSSARY.md": packageGlossary,
      "GLOSSARY-MAP.md": codeSpanMap,
    });

    const env = {
      ...templateUpgradeEnv(),
      BUN_INSTALL_CACHE_DIR: folder("glossary-plan-install-"),
    };
    const stdout = captureStream(process.stdout);
    const stderr = captureStream(process.stderr);

    const planJson = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repository, "--to", targetCommit, "--json"],
      { templateRoot: templateClone, env },
    );
    expect(planJson.exitCode, `${planJson.stderr}${planJson.stdout}`).toBe(0);
    const parsedPlan = JSON.parse(planJson.stdout) as {
      readonly predictedRefusals?: readonly {
        readonly message: string;
        readonly repair: string;
      }[];
    };
    const expectedRefusals = [
      {
        message:
          "GLOSSARY-MAP.md writes packages/sample-kit/GLOSSARY.md as code, so no check reads it as a glossary.",
        repair: "make it a Markdown link.",
      },
      {
        message:
          "GLOSSARY-MAP.md writes GLOSSARY.md as code, so no check reads it as a glossary.",
        repair: "make it a Markdown link.",
      },
    ];
    expect(parsedPlan.predictedRefusals).toEqual(expectedRefusals);

    const planText = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repository, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );
    expect(planText.exitCode, `${planText.stderr}${planText.stdout}`).toBe(0);
    expect(planText.stdout).toContain(
      "Predicted refusals (apply will refuse until fixed):",
    );
    for (const refusal of expectedRefusals) {
      expect(planText.stdout).toContain(
        `${refusal.message} Repair: ${refusal.repair}`,
      );
    }

    const applied = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["apply", "--repository", repository, "--to", targetCommit, "--json"],
      { templateRoot: templateClone, env },
    );
    expect(applied.exitCode, `${applied.stderr}${applied.stdout}`).toBe(1);
    const parsedApply = JSON.parse(applied.stderr) as {
      readonly status: string;
      readonly error: {
        readonly code: string;
        readonly message: string;
        readonly retrySafe: boolean;
      };
    };
    expect(parsedApply.status).toBe("refused");
    expect(parsedApply.error.code, parsedApply.error.message).toBe(
      "runtime_failure",
    );
    expect(parsedApply.error.retrySafe).toBe(false);
    expect(parsedApply.error.message).toBe(
      expectedRefusals
        .map((refusal) => `${refusal.message} Repair: ${refusal.repair}`)
        .join("\n"),
    );

    const linkedMap = [
      "# Glossary map",
      "",
      "Each context has one glossary.",
      "",
      "| Context | Glossary | Owns |",
      "| --- | --- | --- |",
      "| sample-kit | [packages/sample-kit/GLOSSARY.md](packages/sample-kit/GLOSSARY.md) | Package words. |",
      "| Root | [GLOSSARY.md](GLOSSARY.md) | Repository words. |",
      "",
    ].join("\n");
    commitIn(repository, "use Markdown links in glossary map", {
      "GLOSSARY-MAP.md": linkedMap,
    });

    const cleanPlanJson = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repository, "--to", targetCommit, "--json"],
      { templateRoot: templateClone, env },
    );
    expect(
      cleanPlanJson.exitCode,
      `${cleanPlanJson.stderr}${cleanPlanJson.stdout}`,
    ).toBe(0);
    const parsedCleanPlan = JSON.parse(cleanPlanJson.stdout) as {
      readonly predictedRefusals?: unknown;
    };
    expect(parsedCleanPlan.predictedRefusals).toBeUndefined();

    const cleanPlanText = await invokeTemplateUpgradeMain(
      stdout,
      stderr,
      ["plan", "--repository", repository, "--to", targetCommit],
      { templateRoot: templateClone, env },
    );
    expect(
      cleanPlanText.exitCode,
      `${cleanPlanText.stderr}${cleanPlanText.stdout}`,
    ).toBe(0);
    expect(cleanPlanText.stdout).not.toContain("Predicted refusals");
    expect(cleanPlanText.stdout).not.toContain("apply will refuse");
  },
  processWatchdog(6),
);

test("planGlossaryContractRefusals covers the class of glossary contract violations and matches the glossary reader word for word", () => {
  const rootGlossary = "# Root glossary\n\n**Catalog**:\nRoot domain term.\n";
  const packageGlossary =
    "# Package glossary\n\n**Widget**:\nPackage domain term.\n";

  const violationCases: readonly {
    readonly label: string;
    readonly files: Readonly<Record<string, string>>;
    readonly expectedFragment: string;
  }[] = [
    ...[
      "GLOSSARY.md",
      "packages/alpha/GLOSSARY.md",
      "packages/a/b/GLOSSARY.md",
    ].map((glossaryPath) => ({
      label: `code span ${glossaryPath}`,
      files: {
        "GLOSSARY.md": rootGlossary,
        "GLOSSARY-MAP.md": `| Context | Glossary |\n| --- | --- |\n| ctx | \`${glossaryPath}\` |\n`,
      },
      expectedFragment: `GLOSSARY-MAP.md writes ${glossaryPath} as code, so no check reads it as a glossary. Repair: make it a Markdown link.`,
    })),
    ...["./GLOSSARY.md", "/GLOSSARY.md", "packages/../GLOSSARY.md"].map(
      (nonPlainPath) => ({
        label: `non-plain link ${nonPlainPath}`,
        files: {
          "GLOSSARY.md": rootGlossary,
          "GLOSSARY-MAP.md": `| Context | Glossary |\n| --- | --- |\n| ctx | [Root](${nonPlainPath}) |\n`,
        },
        expectedFragment: `GLOSSARY-MAP.md points to ${nonPlainPath}, which is not a plain repository-relative path. Repair:`,
      }),
    ),
    {
      label: "missing linked glossary",
      files: {
        "GLOSSARY.md": rootGlossary,
        "GLOSSARY-MAP.md":
          "| Context | Glossary |\n| --- | --- |\n| Root | [Root](GLOSSARY.md) |\n| Missing | [Missing](packages/missing/GLOSSARY.md) |\n",
      },
      expectedFragment:
        "GLOSSARY-MAP.md points to packages/missing/GLOSSARY.md, which does not exist. Repair: correct the link, or remove its row.",
    },
    {
      label: "duplicate term across linked glossaries",
      files: {
        "GLOSSARY.md": rootGlossary,
        "packages/alpha/GLOSSARY.md":
          "# Alpha\n\n**Catalog**:\nDuplicate definition.\n",
        "GLOSSARY-MAP.md":
          "| Context | Glossary |\n| --- | --- |\n| Root | [Root](GLOSSARY.md) |\n| Alpha | [Alpha](packages/alpha/GLOSSARY.md) |\n",
      },
      expectedFragment:
        '"Catalog" is defined in both GLOSSARY.md and packages/alpha/GLOSSARY.md. Repair:',
    },
    {
      label: "undefined bolded term in map",
      files: {
        "GLOSSARY.md": rootGlossary,
        "GLOSSARY-MAP.md":
          "| Context | Owns | Where |\n| --- | --- | --- |\n| Root | **GhostTerm** | [Root](GLOSSARY.md) |\n",
      },
      expectedFragment:
        'GLOSSARY-MAP.md bolds "GhostTerm" in the row of "Root", and no glossary defines it. Repair: add its entry, or unbold it.',
    },
    {
      label: "unbalanced parenthesis in Avoid line",
      files: {
        "GLOSSARY.md":
          "# Root glossary\n\n**Catalog**:\nRoot domain term.\n_Avoid_: legacy (unclosed note\n",
        "GLOSSARY-MAP.md":
          "| Context | Glossary |\n| --- | --- |\n| Root | [Root](GLOSSARY.md) |\n",
      },
      expectedFragment:
        'GLOSSARY.md: the Avoid line for "Catalog" has a parenthesis with no partner, so the words its note covers cannot be told. Repair:',
    },
  ];

  for (const testCase of violationCases) {
    const worktree = folder("glossary-class-");
    for (const [relativePath, content] of Object.entries(testCase.files)) {
      write(worktree, relativePath, content);
    }
    const problems = readGlossaryProblems(worktree);
    expect(problems.length, testCase.label).toBeGreaterThan(0);

    const predicted = planGlossaryContractRefusals(worktree);
    expect(predicted.length, testCase.label).toBe(problems.length);
    for (const refusal of predicted) {
      expect(refusal.message.length, testCase.label).toBeGreaterThan(0);
      expect(refusal.repair.length, testCase.label).toBeGreaterThan(0);
    }
    const formatted = predicted.map(
      (refusal) => `${refusal.message} Repair: ${refusal.repair}`,
    );
    expect(formatted, testCase.label).toEqual([...problems]);
    expect(formatted.join("\n"), testCase.label).toContain(
      testCase.expectedFragment,
    );
  }

  const validCases: readonly Readonly<Record<string, string>>[] = [
    {},
    { "GLOSSARY.md": rootGlossary },
    {
      "GLOSSARY.md": rootGlossary,
      "packages/alpha/GLOSSARY.md": packageGlossary,
      "GLOSSARY-MAP.md":
        "| Context | Glossary |\n| --- | --- |\n| Root | [Root](GLOSSARY.md) |\n| Alpha | [Alpha](packages/alpha/GLOSSARY.md) |\n",
    },
  ];
  for (const files of validCases) {
    const worktree = folder("glossary-valid-");
    for (const [relativePath, content] of Object.entries(files)) {
      write(worktree, relativePath, content);
    }
    expect(planGlossaryContractRefusals(worktree)).toEqual([]);
  }
});
