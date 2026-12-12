import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isWorkspaceRepository,
  listWorkspacePackages,
} from "../../scripts/package-lister.ts";

const UPLOAD_ARTIFACT = "actions/upload-artifact";
const HOSTED_CHECK_WORKFLOW = ".github/workflows/ci.yml";
const REPORT_FILE = ".test-results/junit.xml";
const ONE_PACKAGE_WORKFLOW = "generated-repository/hosted-check/ci.yml";
const WORKSPACE_WORKFLOW =
  "generated-repository/overlay/.github/workflows/hosted-check.yml";

function field(value: unknown, ...keys: readonly string[]): unknown {
  return keys.reduce<unknown>(
    (current, key) =>
      typeof current === "object" &&
      current !== null &&
      Object.hasOwn(current, key)
        ? Reflect.get(current, key)
        : undefined,
    value,
  );
}

function manifestAt(
  generated: string,
  name: string,
  path: string,
): { readonly manifest: unknown } | { readonly problem: string } {
  try {
    return {
      manifest: JSON.parse(readFileSync(join(generated, path), "utf8")),
    };
  } catch (error) {
    return {
      problem: `${name} ${path} cannot be read as JSON (${error instanceof Error ? error.message : String(error)}). Repair: make ${path} valid JSON, or Bootstrap the repository again so it is written.`,
    };
  }
}

function uploadStep(document: unknown): unknown {
  const steps = field(document, "jobs", "check", "steps");
  const listed: readonly unknown[] = Array.isArray(steps) ? steps : [];
  return listed.find((step) =>
    String(field(step, "uses")).startsWith(`${UPLOAD_ARTIFACT}@`),
  );
}

function uploadPatterns(upload: unknown): readonly string[] {
  const path = field(upload, "with", "path");
  return typeof path === "string"
    ? path
        .split("\n")
        .map((line) => line.trim().replace(/^\.\//, ""))
        .filter((line) => line !== "")
    : [];
}

function uploaded(report: string, patterns: readonly string[]): boolean {
  const matches = (pattern: string) => new Bun.Glob(pattern).match(report);
  return (
    patterns.some((pattern) => !pattern.startsWith("!") && matches(pattern)) &&
    !patterns.some(
      (pattern) => pattern.startsWith("!") && matches(pattern.slice(1)),
    )
  );
}

function workflowDocument(
  generated: string,
  where: string,
): { readonly document: unknown } | { readonly problem: string } {
  try {
    return {
      document: Bun.YAML.parse(
        readFileSync(join(generated, HOSTED_CHECK_WORKFLOW), "utf8"),
      ),
    };
  } catch (error) {
    return {
      problem: `${where} cannot be read as YAML (${error instanceof Error ? error.message : String(error)}). Repair: Bootstrap the repository again, so its Hosted check workflow is written.`,
    };
  }
}

export function testReportProblems(generated: string, name: string): string[] {
  const where = `${name} ${HOSTED_CHECK_WORKFLOW}`;
  if (!existsSync(join(generated, "package.json")))
    return [
      `${where} cannot be matched to the packages whose JUnit reports it uploads: the repository has no package.json. Repair: Bootstrap the repository again, so its root package.json is written.`,
    ];
  const read = workflowDocument(generated, where);
  if ("problem" in read) return [read.problem];
  const root = manifestAt(generated, name, "package.json");
  if ("problem" in root) return [root.problem];
  const unreadable: string[] = [];
  const manifest = (path: string): unknown => {
    const parsed = manifestAt(generated, name, path);
    if ("manifest" in parsed) return parsed.manifest;
    unreadable.push(parsed.problem);
    return undefined;
  };
  const manifestPaths = [
    ...new Bun.Glob("**/package.json").scanSync({ cwd: generated }),
  ].filter((path) => !path.split("/").includes("node_modules"));
  const listed = listWorkspacePackages(root.manifest, manifestPaths, manifest);
  if (unreadable.length > 0) return unreadable;
  const workflow = isWorkspaceRepository(listed)
    ? WORKSPACE_WORKFLOW
    : ONE_PACKAGE_WORKFLOW;
  const upload = uploadStep(read.document);
  const patterns = uploadPatterns(upload);
  const reports = [...new Set([".", ...listed])]
    .filter(
      (folder) =>
        typeof field(
          folder === "." ? root.manifest : manifest(`${folder}/package.json`),
          "scripts",
          "test",
        ) === "string",
    )
    .map((folder) =>
      folder === "." ? REPORT_FILE : `${folder}/${REPORT_FILE}`,
    );
  if (reports.length > 0 && upload === undefined)
    return [
      `${where} has no ${UPLOAD_ARTIFACT} step, so the Hosted check uploads no package's JUnit report. Repair: restore the ${UPLOAD_ARTIFACT} step in ${workflow}.`,
    ];
  const hiddenFiles =
    reports.length > 0 && field(upload, "with", "include-hidden-files") !== true
      ? [
          `${where} uploads JUnit reports from hidden .test-results folders without include-hidden-files: true, so upload-artifact skips them and the Hosted check loses every package's test results. Repair: set include-hidden-files: true on the upload step in ${workflow}.`,
        ]
      : [];
  return [
    ...hiddenFiles,
    ...reports
      .filter((report) => !uploaded(report, patterns))
      .map(
        (report) =>
          `${where} does not upload ${report}, the JUnit report its package's test script writes under CI, so the Hosted check loses that package's test results. Repair: set the upload step's path to **/${REPORT_FILE} in ${workflow}.`,
      ),
  ];
}

export type JunitUploadReading = {
  readonly uploads: number;
  readonly problems: readonly string[];
};

export function junitUploadReading(
  workflowText: string,
  label: string,
): JunitUploadReading {
  const jobs = field(Bun.YAML.parse(workflowText), "jobs");
  const problems: string[] = [];
  let uploads = 0;
  for (const [job, definition] of Object.entries(
    typeof jobs === "object" && jobs !== null ? jobs : {},
  )) {
    const steps = field(definition, "steps");
    for (const step of Array.isArray(steps) ? steps : []) {
      if (
        !String(field(step, "uses")).startsWith(`${UPLOAD_ARTIFACT}@`) ||
        !String(field(step, "with", "path")).includes("junit.xml")
      )
        continue;
      uploads += 1;
      const setting = field(step, "with", "if-no-files-found");
      if (setting !== "warn")
        problems.push(
          `${label} job ${JSON.stringify(job)} uploads its JUnit report with if-no-files-found: ${String(setting)}, so a pull request whose diff selects no test task fails on a report it never needed. Repair: set if-no-files-found: warn on that step in ${label}; a test run that starts and writes no report still fails through the Test run's own refusal.`,
        );
    }
  }
  return { uploads, problems };
}
