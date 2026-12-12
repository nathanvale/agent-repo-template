import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Layout } from "../../../src/shared/layout.ts";
import { mergeTemplateUpgradeTrees } from "../../../src/template-upgrade/template-upgrade.ts";
import { ROOT } from "../../support/bootstrap-cli-fixture.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";

const folder = ownedFolders();
const scriptGate = "if (import.meta.main) {\n";
const cliGate = "if (import.meta.main) await runProcess";

const layouts: readonly { readonly layout: Layout; readonly cli: string }[] = [
  { layout: { kind: "one-package" }, cli: "src/cli.ts" },
  {
    layout: { kind: "workspace", frontDoorPackage: "packages/demo" },
    cli: "packages/demo/src/cli.ts",
  },
];

const scripts = [
  "scripts/check-commit-labels.ts",
  "scripts/check-gated-paths.ts",
] as const;

function templateFile(path: string): string {
  return readFileSync(
    join(
      ROOT,
      "generated-repository",
      path.replace(/^src\//, "application/src/"),
    ),
    "utf8",
  );
}

function withoutScriptGate(guarded: string): string {
  const start = guarded.indexOf(scriptGate);
  expect(start).toBeGreaterThan(0);
  expect(guarded.endsWith("}\n")).toBe(true);
  const body = guarded.slice(start + scriptGate.length, -"}\n".length);
  return `${guarded.slice(0, start)}${body.replace(/^ {2}/gm, "")}`;
}

function wrappedInMain(guarded: string): string {
  return `${guarded.replace(scriptGate, "async function main(): Promise<void> {\n")}\nif (import.meta.main) await main();\n`;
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
    const unguardedCli = guardedCli.replace(cliGate, "await runProcess");

    test(`keeps copies that already carry the template's exact gate, with no conflict (${layout.kind})`, async () => {
      const files = [
        ...scripts.map((path) => {
          const after = templateFile(path);
          return { path, before: withoutScriptGate(after), after, ours: after };
        }),
        {
          path: cli,
          before: unguardedCli,
          after: guardedCli,
          ours: guardedCli,
        },
      ];
      expect(await upgrade(layout, files)).toEqual([
        ...scripts.map((path) => ({
          path,
          outcome: "already-applied",
          merged: templateFile(path),
        })),
        { path: cli, outcome: "template-copy-changed", merged: guardedCli },
      ]);
    });

    test(`names a conflict on a script whose own gate wraps the body in main(), never overwriting it silently (${layout.kind})`, async () => {
      const files = scripts.map((path) => {
        const after = templateFile(path);
        return {
          path,
          before: withoutScriptGate(after),
          after,
          ours: wrappedInMain(after),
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
        scripts.map((path) => ({ path, outcome: "conflict", marked: true })),
      );
    });
  },
);
