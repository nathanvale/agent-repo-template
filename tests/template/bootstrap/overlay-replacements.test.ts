import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { OVERLAY_FOLDER } from "../../../src/shared/recipe.ts";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  ROOT,
} from "../../support/bootstrap-cli-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

const replacements: ReadonlyMap<
  string,
  {
    readonly recipe: string;
    readonly differences: readonly (readonly [string, string])[];
  }
> = new Map([
  [
    ".github/workflows/hosted-check.yml",
    {
      recipe: "generated-repository/hosted-check/ci.yml",
      differences: [
        [
          "          path: .test-results/junit.xml\n",
          '          path: "**/.test-results/junit.xml"\n',
        ],
      ],
    },
  ],
  [
    "check-test-counts.ts",
    {
      recipe: "generated-repository/scripts/check-test-counts.ts",
      differences: [
        [
          '} from "../tests/support/test-run-report.ts";\n',
          '} from "../packages/test-support/src/test-run-report.ts";\n',
        ],
      ],
    },
  ],
  [
    "pointer-skill-pin.ts",
    {
      recipe: "generated-repository/scripts/pointer-skill-pin.ts",
      differences: [
        [
          'export { kernelPinRefusalText, resolveKernelPin } from "./kernel-pin.ts";\n',
          'export {\n  kernelPinRefusalText,\n  resolveKernelPin,\n} from "../packages/repository-checks/src/kernel-pin.ts";\n',
        ],
      ],
    },
  ],
  [
    "packages/test-support/src/process-runner.ts",
    { recipe: "scripts/process-runner.ts", differences: [] },
  ],
  [
    "packages/test-support/src/test-run-report.ts",
    { recipe: "tests/support/test-run-report.ts", differences: [] },
  ],
  [
    "packages/test-support/src/git-environment.ts",
    { recipe: "scripts/git-environment.ts", differences: [] },
  ],
  [
    "packages/test-support/src/refusal-entry.ts",
    {
      recipe: "generated-repository/scripts/refusal-entry.ts",
      differences: [],
    },
  ],
  [
    "packages/repository-checks/src/refusal-entry.ts",
    {
      recipe: "generated-repository/scripts/refusal-entry.ts",
      differences: [],
    },
  ],
  [
    ".github/instructions/src.instructions.md",
    {
      recipe:
        "generated-repository/github-templates/instructions/src.instructions.md",
      differences: [
        [
          'applyTo: "src/**/*.ts,scripts/**/*.ts"\n',
          'applyTo: "packages/*/src/**/*.ts,scripts/**/*.ts"\n',
        ],
      ],
    },
  ],
]);

test("the Overlay's replacements of recipe files match the file they replace apart from the differences listed here", () => {
  expect(
    [...replacements].flatMap(([path, { recipe, differences }]) => {
      const expected = differences.reduce(
        (text, [before, after]) => {
          expect(text).toContain(before);
          return text.replace(before, after);
        },
        readFileSync(join(ROOT, recipe), "utf8"),
      );
      return readFileSync(join(ROOT, OVERLAY_FOLDER, path), "utf8") === expected
        ? []
        : [`${OVERLAY_FOLDER}/${path} differs from ${recipe}`];
    }),
  ).toEqual([]);
});

async function workspaceBootstrap(): Promise<string> {
  const destination = join(temporaryRoot(), "workspace-app");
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
  return destination;
}

test(
  "a Workspace Bootstrap writes the Overlay's hosted-check.yml as .github/workflows/ci.yml, and leaves no hosted-check.yml",
  async () => {
    const workflows = join(await workspaceBootstrap(), ".github/workflows");
    expect({
      ci: readFileSync(join(workflows, "ci.yml"), "utf8"),
      hostedCheck: existsSync(join(workflows, "hosted-check.yml")),
    }).toEqual({
      ci: readFileSync(
        join(ROOT, OVERLAY_FOLDER, ".github/workflows/hosted-check.yml"),
        "utf8",
      ),
      hostedCheck: false,
    });
  },
  processWatchdog(1),
);

function typeScriptFiles(root: string): string[] {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));
}

function isSourceFile(path: string): boolean {
  const [top, , packageFolder] = path.split("/");
  return top === "scripts" || (top === "packages" && packageFolder === "src");
}

test(
  "a Workspace Bootstrap's src instructions file applies to every TypeScript file in a package's src/ and in scripts/, and to no test file",
  async () => {
    const destination = await workspaceBootstrap();
    const instructions = readFileSync(
      join(destination, ".github/instructions/src.instructions.md"),
      "utf8",
    );
    const frontMatter = /^---\n([\s\S]*?)\n---\n/.exec(instructions)?.[1];
    const applyTo: unknown = Reflect.get(
      Object(Bun.YAML.parse(frontMatter ?? "")),
      "applyTo",
    );
    const globs = String(applyTo)
      .split(",")
      .map((pattern) => new Bun.Glob(pattern));
    const files = typeScriptFiles(destination);
    const sources = files.filter(isSourceFile);
    expect(
      [
        "packages/demo/src/cli.ts",
        "packages/repository-checks/src/kernel-pin.ts",
        "packages/test-support/src/test-run.ts",
        "packages/test-support/src/test-run-report.ts",
        "scripts/check-names.ts",
      ].filter((path) => !sources.includes(path)),
    ).toEqual([]);
    expect({
      unreviewed: sources.filter(
        (path) => !globs.some((glob) => glob.match(path)),
      ),
      reviewedTests: files
        .filter((path) => path.split("/").includes("tests"))
        .filter((path) => globs.some((glob) => glob.match(path))),
    }).toEqual({ unreviewed: [], reviewedTests: [] });
  },
  processWatchdog(1),
);
