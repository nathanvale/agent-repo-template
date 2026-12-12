import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Layout } from "../../../src/shared/layout.ts";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade/template-upgrade.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { gitOutput } from "../../support/git-fixture.ts";

const folder = ownedFolders();
const ungatedRevision = "61ff0ff9";
const gatedRevision = "fbb85401";
const cliGate = "if (import.meta.main) await runProcess";

const layouts: readonly { readonly layout: Layout; readonly cli: string }[] = [
  { layout: { kind: "one-package" }, cli: "src/cli.ts" },
  {
    layout: { kind: "workspace", frontDoorPackage: "packages/demo" },
    cli: "packages/demo/src/cli.ts",
  },
];

const scripts = [
  {
    path: "scripts/check-commit-labels.ts",
    firstStatement: "const base =",
    exactGateOutcome: "already-applied",
  },
  {
    path: "scripts/check-gated-paths.ts",
    firstStatement: 'git("cat-file"',
    exactGateOutcome: "merge",
  },
] as const;

function templatePath(path: string): string {
  return join(
    "generated-repository",
    path.replace(/^src\//, "application/src/"),
  );
}

function templateFile(path: string): string {
  return gitOutput(ROOT, "show", `${gatedRevision}:${templatePath(path)}`);
}

function ungatedFile(path: string): string {
  return gitOutput(ROOT, "show", `${ungatedRevision}:${templatePath(path)}`);
}

function wrapped(
  ungated: string,
  firstStatement: string,
  opening: string,
  closing: string,
): string {
  const start = ungated.indexOf(firstStatement);
  expect(start).toBeGreaterThan(0);
  const body = ungated.slice(start).replace(/^(?=.)/gm, "  ");
  return `${ungated.slice(0, start)}${opening}\n${body}}\n${closing}`;
}

async function upgrade(
  layout: Layout,
  files: readonly {
    readonly path: string;
    readonly before: string;
    readonly after: string;
    readonly ours: string;
  }[],
) {
  const oldFolder = folder("entry-files-old-");
  const newFolder = folder("entry-files-new-");
  const oursFolder = folder("entry-files-ours-");
  for (const { path, before, after, ours } of files) {
    write(oldFolder, path, before);
    write(newFolder, path, after);
    write(oursFolder, path, ours);
  }
  const rows = await mergeTemplateUpgradeTrees(
    { oldFolder, newFolder, targetFolder: oursFolder },
    layout,
  );
  return files.map(({ path }) => ({
    path,
    outcome: String(rows.find((row) => row.path === path)?.outcome),
    merged: readFileSync(join(oursFolder, path), "utf8"),
  }));
}

describe.each(layouts)(
  "a Template upgrade of the entry files",
  ({ layout, cli }) => {
    const guardedCli = templateFile("src/cli.ts");
    const ungatedCli = ungatedFile("src/cli.ts");

    test(`keeps an ungated copy that gained the template's exact gate by hand, with no conflict (${layout.kind})`, async () => {
      const files = [
        ...scripts.map(({ path, firstStatement }) => {
          const before = ungatedFile(path);
          return {
            path,
            before,
            after: templateFile(path),
            ours: wrapped(
              before,
              firstStatement,
              "if (import.meta.main) {",
              "",
            ),
          };
        }),
        {
          path: cli,
          before: ungatedCli,
          after: guardedCli,
          ours: ungatedCli.replace("await runProcess", cliGate),
        },
      ];
      expect(await upgrade(layout, files)).toEqual([
        ...scripts.map(({ path, exactGateOutcome }) => ({
          path,
          outcome: exactGateOutcome,
          merged: templateFile(path),
        })),
        {
          path: cli,
          outcome: "template-copy-changed",
          merged: ungatedCli.replace("await runProcess", cliGate),
        },
      ]);
    });

    test(`names a conflict on a script whose own gate wraps the body in main(), never overwriting it silently (${layout.kind})`, async () => {
      const files = scripts.map(({ path, firstStatement }) => {
        const before = ungatedFile(path);
        return {
          path,
          before,
          after: templateFile(path),
          ours: wrapped(
            before,
            firstStatement,
            "async function main(): Promise<void> {",
            "\nif (import.meta.main) await main();\n",
          ),
        };
      });
      const merged = await upgrade(layout, files);
      expect(
        merged.map(({ path, outcome, merged: text }) => ({
          path,
          outcome,
          marked: text.includes("<<<<<<<") && text.includes(">>>>>>>"),
        })),
      ).toEqual(
        scripts.map(({ path }) => ({
          path,
          outcome: "conflict",
          marked: true,
        })),
      );
    });
  },
);
