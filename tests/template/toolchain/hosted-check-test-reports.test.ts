import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  invoke,
  requireSuccess,
  ROOT,
} from "../../support/bootstrap-cli-fixture.ts";
import { generatedHostedCheckProblems } from "../../support/generated-hosted-check.ts";
import { processWatchdog } from "../../support/process.ts";
import { testFolder } from "../../support/test-folder.ts";

const folders: string[] = [];

afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true });
});

const ONE_PACKAGE_WORKFLOW = readFileSync(
  join(ROOT, "generated-repository/hosted-check/ci.yml"),
  "utf8",
);
const UPLOAD_PATH = "          path: .test-results/junit.xml\n";

function workflowUploading(paths: readonly string[]): string {
  expect(ONE_PACKAGE_WORKFLOW).toContain(UPLOAD_PATH);
  return ONE_PACKAGE_WORKFLOW.replace(
    UPLOAD_PATH,
    `          path: |\n${paths.map((path) => `            ${path}\n`).join("")}`,
  );
}

function manifest(fields: Record<string, unknown>): string {
  return `${JSON.stringify(fields)}\n`;
}

const testScript = { scripts: { test: "test-run tests" } };

const workspaceFiles: Record<string, string> = {
  "package.json": manifest({
    name: "workspace-app",
    workspaces: { packages: [".", "packages/*"] },
  }),
  "packages/demo/package.json": manifest({ name: "@repo/demo", ...testScript }),
  "packages/repository-checks/package.json": manifest({
    name: "@repo/repository-checks",
    ...testScript,
  }),
  "packages/test-support/package.json": manifest({
    name: "@repo/test-support",
  }),
};

function problemsFor(
  files: Record<string, string>,
  uploads: readonly string[],
): Promise<string[]> {
  const root = testFolder("hosted-check-test-reports-");
  folders.push(root);
  for (const [path, content] of Object.entries({
    ...files,
    ".github/workflows/ci.yml": workflowUploading(uploads),
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return generatedHostedCheckProblems(ROOT, root, "fixture");
}

function missing(report: string, workflow: "overlay" | "one-package"): string {
  return `fixture .github/workflows/ci.yml does not upload ${report}, the JUnit report its package's test script writes under CI, so the Hosted check loses that package's test results. Repair: set the upload step's path to **/.test-results/junit.xml in ${workflow === "overlay" ? "generated-repository/overlay/.github/workflows/ci.yml" : "generated-repository/hosted-check/ci.yml"}.`;
}

test(
  "a Workspace repository Bootstrap generates uploads the JUnit report of every package with a test script",
  async () => {
    const destination = join(
      testFolder("hosted-check-test-reports-"),
      "workspace-app",
    );
    folders.push(dirname(destination));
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
    expect(
      await generatedHostedCheckProblems(ROOT, destination, "generated"),
    ).toEqual([]);
  },
  processWatchdog(1),
);

test.each<[string, readonly string[], readonly string[]]>([
  [
    "the one-package upload path",
    [".test-results/junit.xml"],
    [
      "packages/demo/.test-results/junit.xml",
      "packages/repository-checks/.test-results/junit.xml",
    ],
  ],
  ["every report at any depth", ["**/.test-results/junit.xml"], []],
  [
    "only the Front door package's report",
    ["packages/demo/.test-results/junit.xml"],
    ["packages/repository-checks/.test-results/junit.xml"],
  ],
  [
    "every report except the Front door package's",
    ["**/.test-results/junit.xml", "!packages/demo/**"],
    ["packages/demo/.test-results/junit.xml"],
  ],
  [
    "each package's report by its own path",
    [
      "./packages/demo/.test-results/junit.xml",
      "packages/repository-checks/.test-results/junit.xml",
    ],
    [],
  ],
])(
  "in a Workspace repository, uploading %s misses exactly %p",
  async (_upload, uploads, reports) => {
    expect(await problemsFor(workspaceFiles, uploads)).toEqual(
      reports.map((report) => missing(report, "overlay")),
    );
  },
);

test("a package gains a JUnit report to upload once it has a test script", async () => {
  const uploads = ["packages/*/.test-results/junit.xml"];
  expect(await problemsFor(workspaceFiles, uploads)).toEqual([]);
  expect(
    await problemsFor(
      {
        ...workspaceFiles,
        "package.json": manifest({
          name: "workspace-app",
          workspaces: { packages: [".", "packages/*"] },
          ...testScript,
        }),
      },
      uploads,
    ),
  ).toEqual([missing(".test-results/junit.xml", "overlay")]);
});

test("in a one-package repository, the root's report must be uploaded", async () => {
  const files = { "package.json": manifest({ name: "app", ...testScript }) };
  expect(await problemsFor(files, [".test-results/junit.xml"])).toEqual([]);
  expect(
    await problemsFor(files, ["packages/*/.test-results/junit.xml"]),
  ).toEqual([missing(".test-results/junit.xml", "one-package")]);
});

test("a repository with no package.json fails, naming the missing manifest", async () => {
  expect(await problemsFor({}, ["**/.test-results/junit.xml"])).toEqual([
    "fixture .github/workflows/ci.yml cannot be matched to the packages whose JUnit reports it uploads: the repository has no package.json. Repair: Bootstrap the repository again, so its root package.json is written.",
  ]);
});
