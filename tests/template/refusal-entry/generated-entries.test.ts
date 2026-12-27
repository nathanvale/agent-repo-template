import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { cpSync, rmSync } from "node:fs";
import { join } from "node:path";
import { invoke, requireSuccess } from "../../support/bootstrap-cli-fixture.ts";
import { generatedRepositoryOnce } from "../../support/generated-lint.ts";
import { linkTemplatePackagesAndKernel } from "../../support/kernel-sibling.ts";
import { spawnBounded } from "../../support/process.ts";
import {
  refusalLine,
  repairScriptsMissingFrom,
  runFromDeletedFolder,
  runWithUnreadableArguments,
  shippedEntries,
  unreadableArgumentsCause,
} from "../../support/refusal-entry-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

setDefaultTimeout(180_000);

const singleLayout = generatedRepositoryOnce("refusal-entry-single-");
const workspaceFolder = testFolder("refusal-entry-workspace-");
afterAll(() => rmSync(workspaceFolder, { recursive: true }));
let workspace: Promise<string> | undefined;

async function bootstrappedWorkspace(): Promise<string> {
  const destination = join(workspaceFolder, "repository");
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/spec",
      "--front-door-package",
      "packages/demo",
      "--json",
    ),
    "bootstrap",
  );
  linkTemplatePackagesAndKernel(destination);
  return destination;
}

function workspaceLayout(): Promise<string> {
  workspace ??= bootstrappedWorkspace();
  return workspace;
}

const sharedEntries = [
  ["scripts/check-fallow.ts", "quality:fallow", "ENOENT"],
  ["scripts/check-fallow-gate.ts", "quality:fallow:gate", "ENOENT"],
  [
    "scripts/check-test-only-exports.ts",
    "quality:fallow:test-only-exports",
    "ENOENT",
  ],
  [
    "scripts/check-recorded-health-sizes.ts",
    "check-recorded-health-sizes",
    "ENOENT",
  ],
  ["scripts/check-commit-labels.ts", "check:commit-labels", "ENOENT"],
  ["scripts/check-gated-paths.ts", "check:changesets", "ENOENT"],
  ["scripts/check-test-counts.ts", "check:test-counts", "ENOENT"],
  [
    "scripts/check-in-process-functions.ts",
    "check:in-process-functions",
    "ENOENT",
  ],
  [
    "scripts/check-template-owned-paths.ts",
    "check:template-owned-paths",
    "ENOENT",
  ],
  ["scripts/rewrites/expect-messages.ts", "lint:expect-messages", "ENOENT"],
  ["scripts/check-names.ts", "check:names", "ENOENT"],
  ["scripts/check-file-size.ts", "check:file-size", "not a git repository"],
  ["scripts/check-toolchain.ts", "check:toolchain", "ENOENT"],
  ["scripts/skip-branch-gates.ts", "check:skip-branch-gates", "ENOENT"],
] as const;

const layouts = [
  [
    "generated repository",
    singleLayout,
    [
      ...sharedEntries,
      ["scripts/build-bundles.ts", "build-bundles", "ENOENT"],
      ["scripts/test-run.ts", "test-run", "ENOENT"],
    ],
  ],
  [
    "generated Workspace repository",
    workspaceLayout,
    [
      ...sharedEntries,
      ["packages/test-support/src/test-run.ts", "test-run", "ENOENT"],
      [
        "packages/repository-checks/src/build-bundles.ts",
        "build-bundles",
        "ENOENT",
      ],
    ],
  ],
] as const;

const entryRuns = layouts.flatMap(([layout, root, entries]) =>
  entries.map(
    ([entry, check, cause]) => [layout, entry, check, cause, root] as const,
  ),
);

test.each(entryRuns)(
  "in a %s, %s prints its cause and a Repair naming only scripts that layout defines when its working folder is gone",
  async (_layout, entry, check, cause, layoutRoot) => {
    const root = await layoutRoot();
    const ran = await runFromDeletedFolder(join(root, entry));
    expect(ran.exit, ran.stderr).not.toBe(0);
    expect(ran.stderr).toMatch(refusalLine(check));
    expect(ran.stderr).toContain(cause);
    expect(repairScriptsMissingFrom(ran.stderr, root), ran.stderr).toEqual([]);
  },
);

test.each(layouts)(
  "in a %s, scripts/repo-settings.ts prints its cause and a Repair naming only scripts that layout defines when reading its arguments throws",
  async (_layout, layoutRoot) => {
    const root = await layoutRoot();
    const ran = await runWithUnreadableArguments(
      join(root, "scripts/repo-settings.ts"),
    );
    expect(ran.exit, ran.stderr).toBe(1);
    expect(ran.stderr).toMatch(refusalLine("repo-settings"));
    expect(ran.stderr).toContain(unreadableArgumentsCause);
    expect(repairScriptsMissingFrom(ran.stderr, root), ran.stderr).toEqual([]);
  },
);

test.each(layouts)(
  "in a %s, scripts/check-standards-block.ts prints its cause and a Repair naming only scripts that layout defines when the files it reads are missing",
  async (_layout, layoutRoot) => {
    const root = await layoutRoot();
    const copy = testFolder("refusal-entry-standards-");
    try {
      for (const name of [
        "check-standards-block.ts",
        "marked-block.ts",
        "refusal-entry.ts",
      ])
        cpSync(join(root, "scripts", name), join(copy, "scripts", name));
      const ran = await spawnBounded(
        [process.execPath, join(copy, "scripts/check-standards-block.ts")],
        { cwd: copy },
      );
      expect(ran.exit, ran.stderr).toBe(2);
      expect(ran.stderr).toMatch(refusalLine("check:standards-block"));
      expect(ran.stderr).toContain("ENOENT");
      expect(repairScriptsMissingFrom(ran.stderr, root), ran.stderr).toEqual(
        [],
      );
    } finally {
      rmSync(copy, { recursive: true });
    }
  },
);

test.each(layouts)(
  "the entries these tests run are every entry a %s ships",
  async (_layout, layoutRoot, entries) => {
    expect(await shippedEntries(await layoutRoot())).toEqual(
      [
        ...entries.map(([entry]) => entry),
        "scripts/repo-settings.ts",
        "scripts/check-standards-block.ts",
      ].toSorted(),
    );
  },
);
