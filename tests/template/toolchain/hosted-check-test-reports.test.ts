import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  invoke,
  requireSuccess,
  ROOT,
} from "../../support/bootstrap-cli-fixture.ts";
import { generatedHostedCheckProblems } from "../../support/generated-hosted-check.ts";
import { testReportProblems } from "../../support/hosted-check-test-reports.ts";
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
): string[] {
  const root = testFolder("hosted-check-test-reports-");
  folders.push(root);
  for (const [path, content] of Object.entries({
    ...files,
    ".github/workflows/ci.yml": workflowUploading(uploads),
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return testReportProblems(root, "fixture");
}

function missing(report: string, workflow: "overlay" | "one-package"): string {
  return `fixture .github/workflows/ci.yml does not upload ${report}, the JUnit report its package's test script writes under CI, so the Hosted check loses that package's test results. Repair: set the upload step's path to **/.test-results/junit.xml in ${workflow === "overlay" ? "generated-repository/overlay/.github/workflows/hosted-check.yml" : "generated-repository/hosted-check/ci.yml"}.`;
}

test.each<[string, readonly string[]]>([
  ["a Workspace repository", ["--front-door-package", "packages/demo"]],
  ["a one-package repository", []],
])(
  "%s Bootstrap generates uploads the JUnit report of every package with a test script",
  async (_layout, options) => {
    const destination = join(
      testFolder("hosted-check-test-reports-"),
      "generated-app",
    );
    folders.push(dirname(destination));
    requireSuccess(
      await invoke(
        "--destination",
        destination,
        "--source-packet",
        "https://example.test/spec",
        ...options,
        "--json",
      ),
      "bootstrap",
    );
    expect({
      hostedCheck: await generatedHostedCheckProblems(
        ROOT,
        destination,
        "generated",
      ),
      testReports: testReportProblems(destination, "generated"),
    }).toEqual({ hostedCheck: [], testReports: [] });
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
    "nothing but an exclusion",
    ["!packages/demo/**"],
    [
      "packages/demo/.test-results/junit.xml",
      "packages/repository-checks/.test-results/junit.xml",
    ],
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
  (_upload, uploads, reports) => {
    expect(problemsFor(workspaceFiles, uploads)).toEqual(
      reports.map((report) => missing(report, "overlay")),
    );
  },
);

test.each<[string, string]>([
  ["leaves out include-hidden-files", ""],
  [
    "sets include-hidden-files to false",
    "          include-hidden-files: false\n",
  ],
])(
  "an upload step that %s fails once, since upload-artifact skips the hidden .test-results folders",
  (_case, hiddenFiles) => {
    const root = testFolder("hosted-check-test-reports-");
    folders.push(root);
    const hidden = "          include-hidden-files: true\n";
    const workflow = workflowUploading(["**/.test-results/junit.xml"]);
    expect(workflow).toContain(hidden);
    for (const [path, content] of Object.entries({
      ...workspaceFiles,
      ".github/workflows/ci.yml": workflow.replace(hidden, hiddenFiles),
    })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    expect(testReportProblems(root, "fixture")).toEqual([
      "fixture .github/workflows/ci.yml uploads JUnit reports from hidden .test-results folders without include-hidden-files: true, so upload-artifact skips them and the Hosted check loses every package's test results. Repair: set include-hidden-files: true on the upload step in generated-repository/overlay/.github/workflows/hosted-check.yml.",
    ]);
  },
);

test("an upload step that leaves out include-hidden-files and misses reports fails for each", () => {
  const root = testFolder("hosted-check-test-reports-");
  folders.push(root);
  const hidden = "          include-hidden-files: true\n";
  const workflow = workflowUploading([".test-results/junit.xml"]);
  expect(workflow).toContain(hidden);
  for (const [path, content] of Object.entries({
    ...workspaceFiles,
    ".github/workflows/ci.yml": workflow.replace(hidden, ""),
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  expect(testReportProblems(root, "fixture")).toEqual([
    "fixture .github/workflows/ci.yml uploads JUnit reports from hidden .test-results folders without include-hidden-files: true, so upload-artifact skips them and the Hosted check loses every package's test results. Repair: set include-hidden-files: true on the upload step in generated-repository/overlay/.github/workflows/hosted-check.yml.",
    missing("packages/demo/.test-results/junit.xml", "overlay"),
    missing("packages/repository-checks/.test-results/junit.xml", "overlay"),
  ]);
});

test("a workflow with no upload-artifact step fails once, naming the missing step", () => {
  const root = testFolder("hosted-check-test-reports-");
  folders.push(root);
  const upload = ONE_PACKAGE_WORKFLOW.indexOf(
    "      - name: Upload JUnit test report\n",
  );
  const next = ONE_PACKAGE_WORKFLOW.indexOf("      - name: ", upload + 1);
  expect({ upload: upload > 0, next: next > upload }).toEqual({
    upload: true,
    next: true,
  });
  for (const [path, content] of Object.entries({
    ...workspaceFiles,
    ".github/workflows/ci.yml":
      ONE_PACKAGE_WORKFLOW.slice(0, upload) + ONE_PACKAGE_WORKFLOW.slice(next),
  })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  expect(testReportProblems(root, "fixture")).toEqual([
    "fixture .github/workflows/ci.yml has no actions/upload-artifact step, so the Hosted check uploads no package's JUnit report. Repair: restore the actions/upload-artifact step in generated-repository/overlay/.github/workflows/hosted-check.yml.",
  ]);
});

test("a package gains a JUnit report to upload once it has a test script", () => {
  const uploads = ["packages/*/.test-results/junit.xml"];
  expect(problemsFor(workspaceFiles, uploads)).toEqual([]);
  expect(
    problemsFor(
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

test("in a one-package repository, the root's report must be uploaded", () => {
  const files = { "package.json": manifest({ name: "app", ...testScript }) };
  expect(problemsFor(files, [".test-results/junit.xml"])).toEqual([]);
  expect(problemsFor(files, ["packages/*/.test-results/junit.xml"])).toEqual([
    missing(".test-results/junit.xml", "one-package"),
  ]);
});

test("a repository with no package.json fails, naming the missing manifest", () => {
  expect(problemsFor({}, ["**/.test-results/junit.xml"])).toEqual([
    "fixture .github/workflows/ci.yml cannot be matched to the packages whose JUnit reports it uploads: the repository has no package.json. Repair: Bootstrap the repository again, so its root package.json is written.",
  ]);
});

test("a Hosted check workflow that is not YAML fails, naming the workflow", () => {
  const root = testFolder("hosted-check-test-reports-");
  folders.push(root);
  writeFileSync(join(root, "package.json"), manifest(testScript));
  mkdirSync(join(root, ".github/workflows"), { recursive: true });
  writeFileSync(join(root, ".github/workflows/ci.yml"), "jobs: [\n");
  const problems = testReportProblems(root, "fixture");
  expect(problems.length).toBe(1);
  expect(problems[0]).toMatch(
    /^fixture \.github\/workflows\/ci\.yml cannot be read as YAML \(.+\)\. Repair: Bootstrap the repository again, so its Hosted check workflow is written\.$/,
  );
});

test.each<[string, string]>([
  ["the root", "package.json"],
  ["a workspace package", "packages/demo/package.json"],
])(
  "a package.json in %s that is not JSON fails, naming the file",
  (_where, path) => {
    const problems = problemsFor({ ...workspaceFiles, [path]: "{\n" }, [
      "**/.test-results/junit.xml",
    ]);
    expect(problems.length).toBe(1);
    expect(problems[0]).toStartWith(`fixture ${path} cannot be read as JSON (`);
    expect(problems[0]).toEndWith(
      `). Repair: make ${path} valid JSON, or Bootstrap the repository again so it is written.`,
    );
  },
);
