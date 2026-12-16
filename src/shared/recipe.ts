import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  domainDocsBlockName,
  issueTrackerBlockName,
  pullRequestRulesBlockName,
  standardsBlockName,
  supportTrackerBlockName,
  triageLabelsBlockName,
} from "../../scripts/check-standards-block.ts";
import {
  type FrontDoorPackage,
  frontDoorPackageName,
  type Layout,
} from "./layout.ts";

export const OLD_TEMPLATE_JSON_FILE = ".cli-design-template.json";
export const TEMPLATE_UPGRADE_FLOOR =
  "46e0f6659f879b45b68ef64d1d3a72f229b7b3bd";
const BOOTSTRAP_ENTRY_FILE = "src/bootstrap/bootstrap.ts";
const OLD_BOOTSTRAP_ENTRY_FILE = "src/bootstrap.ts";

export function bootstrapEntryPath(checkoutFolder: string): string {
  const moved = join(checkoutFolder, BOOTSTRAP_ENTRY_FILE);
  return existsSync(moved)
    ? moved
    : join(checkoutFolder, OLD_BOOTSTRAP_ENTRY_FILE);
}

export const SKILL_FOLDER = ".agents/skills";
const GITHUB_FOLDER = ".github";
const HOSTED_CHECK_FOLDER = ".github/workflows";
export const CHANGESET_FOLDER = ".changeset";

export interface RecipeCopy {
  readonly from: string;
  readonly into:
    | "."
    | "src"
    | "scripts"
    | "scripts/repository-settings"
    | "scripts/commit-labels"
    | "tests"
    | "tests/support"
    | "config"
    | typeof SKILL_FOLDER
    | typeof GITHUB_FOLDER
    | typeof HOSTED_CHECK_FOLDER
    | typeof CHANGESET_FOLDER;
  readonly only?: readonly string[];
}

export const PIN_SETTINGS = {
  from: "generated-repository/settings",
  into: ".",
} as const satisfies RecipeCopy;

export interface Recipe {
  readonly pin: typeof PIN_SETTINGS;
  readonly copies: readonly RecipeCopy[];
  readonly checkCommand: string;
}

const LINT_RULE_FILES: readonly string[] = [
  "agent-lint-format.mjs",
  "anti-slop-bindings.mjs",
  "anti-slop-rules.mjs",
  "anti-slop-type-rules.mjs",
  "comment-markers.mjs",
  "entry-rules.mjs",
  "expect-rules.mjs",
  "git-environment-rules.mjs",
  "kernel-test-rules.mjs",
  "payload-rules.mjs",
  "platform-rules.mjs",
  "process-runner-only.mjs",
  "rule-docs.mjs",
  "template-rules.mjs",
  "test-api-rules.mjs",
  "test-rules.mjs",
  "value-origin.mjs",
];

const REPOSITORY_CHECK_FILES: readonly string[] = [
  "check-names.ts",
  "check-file-size.ts",
  "check-toolchain.ts",
  "mise-adapter.ts",
  "toolchain-diagnostics.ts",
  "toolchain-workflows.ts",
  "check-standards-block.ts",
  "marked-block.ts",
  "glossary.ts",
  "glossary-map.ts",
  "repository-glossary.ts",
  "glossary-additions.ts",
  "glossary-ownership.ts",
  "name-words.ts",
  "name-moves.ts",
  "plain-words.ts",
  "public-surface.ts",
  "public-declarations.ts",
  "surface-match.ts",
  "staged-texts.ts",
  "package-lister.ts",
  "kernel-pin.ts",
  "repository.ts",
  "git-environment.ts",
  "process-runner.ts",
];

const REPOSITORY_SETTINGS_FILES: readonly string[] = [
  "fixture-file-seam.ts",
  "github-fixture-seam.ts",
  "github-seam.ts",
  "ruleset-read.ts",
  "ruleset-record.ts",
  "settings-apply.ts",
  "settings-definition.ts",
  "settings-drift.ts",
  "settings-read.ts",
  "settings-refusal.ts",
  "workflow-checks.ts",
];

export const KERNEL_RECIPE: Recipe = {
  pin: PIN_SETTINGS,
  copies: [
    {
      from: ".",
      into: ".",
      only: ["repository-settings.json", "mise.toml", "mise.lock", "CLAUDE.md"],
    },
    { from: "generated-repository/application", into: "." },
    { from: "generated-repository/changeset", into: CHANGESET_FOLDER },
    { from: "generated-repository/github-templates", into: GITHUB_FOLDER },
    { from: "generated-repository/hosted-check", into: HOSTED_CHECK_FOLDER },
    { from: "generated-repository/copilot-setup", into: HOSTED_CHECK_FOLDER },
    { from: "generated-repository/scripts", into: "scripts" },
    { from: "src/commits", into: "scripts/commit-labels", only: ["labels.ts"] },
    { from: "src/shared", into: "scripts", only: ["pointer-skill.ts"] },
    {
      from: "src/repository-settings",
      into: "scripts/repository-settings",
      only: REPOSITORY_SETTINGS_FILES,
    },
    {
      from: "scripts",
      into: "scripts",
      only: ["test-run.ts", ...REPOSITORY_CHECK_FILES],
    },
    { from: "generated-repository/skills", into: SKILL_FOLDER },
    {
      from: "tests/support",
      into: "tests/support",
      only: [
        "bounded-wait.ts",
        "loopback-connect-probe.ts",
        "quiet-test-output.ts",
        "test-folder.ts",
        "test-run-folder.ts",
        "test-run-report.ts",
      ],
    },
    { from: "config", into: "config", only: LINT_RULE_FILES },
  ],
  checkCommand: "bun run check",
};

export const KERNEL_LOCKFILE = "generated-repository/bun.lock";
export const WORKSPACE_KERNEL_LOCKFILE =
  "generated-repository/workspace/bun.lock";
export const TEMPLATE_JSON_FILE = ".template.json";
export const STANDARDS_FILE = "CODING_STANDARDS.md";
export const STANDARDS_BLOCK = standardsBlockName;
export const AGENT_DOC_BLOCKS: ReadonlyMap<string, string> = new Map([
  ["docs/agents/issue-tracker.md", issueTrackerBlockName],
  ["docs/agents/support-tracker.md", supportTrackerBlockName],
  ["docs/agents/triage-labels.md", triageLabelsBlockName],
  ["docs/agents/domain.md", domainDocsBlockName],
  ["docs/agents/pull-requests.md", pullRequestRulesBlockName],
]);
export const RECORDED_HITS_FILES: readonly string[] = [
  "recorded-hits/fallow-dead-code.json",
  "recorded-hits/fallow-duplicates.json",
  "recorded-hits/fallow-health.json",
];
export const OLD_RECORDED_HITS_FILES: ReadonlyMap<string, string> = new Map([
  [
    "recorded-hits/fallow-dead-code.json",
    "fallow-dead-code-recorded-hits.json",
  ],
  [
    "recorded-hits/fallow-duplicates.json",
    "fallow-duplicates-recorded-hits.json",
  ],
  ["recorded-hits/fallow-health.json", "fallow-health-recorded-hits.json"],
  ["recorded-hits/file-size.json", "scripts/file-size-recorded-hits.json"],
  ["recorded-hits/eslint-suppressions.json", "eslint-suppressions.json"],
  [
    "recorded-hits/names-check.json",
    "tests/template/names-check/recorded-hits.json",
  ],
  [
    "recorded-hits/unused-terms.json",
    "tests/template/names-check/recorded-unused-terms.json",
  ],
  ["public-surface.json", "tests/template/names-check/public-surface.json"],
]);
export function recordedHitsPaths(file: string): readonly string[] {
  return [file, OLD_RECORDED_HITS_FILES.get(file) ?? file];
}
export const RECORDED_HITS_SCRIPT = "quality:fallow:record-hits";
export const REGENERATE_SCRIPT = "regenerate";

export const REPOSITORY_RECIPE_COPIES: readonly string[] = [
  "README.md",
  "src/cli.ts",
  "src/commands.ts",
  "tests/cli.test.ts",
];

export function copiesOf(recipe: Recipe): readonly RecipeCopy[] {
  return [recipe.pin, ...recipe.copies];
}

export const OVERLAY_FOLDER = "generated-repository/overlay";
const FRONT_DOOR: FrontDoorPackage = "packages/front-door-package";

export const OVERLAY_WORKSPACE_LAYOUT: Layout = {
  kind: "workspace",
  frontDoorPackage: FRONT_DOOR,
};

const REPOSITORY_CHECKS = "packages/repository-checks";
const REPOSITORY_CHECKS_SOURCE = `${REPOSITORY_CHECKS}/src`;
const TEST_SUPPORT = "packages/test-support";

export const PATH_MAP: ReadonlyMap<string, string> = new Map([
  ["src/cli.ts", `${FRONT_DOOR}/src/cli.ts`],
  ["src/commands.ts", `${FRONT_DOOR}/src/commands.ts`],
  ["tests/cli.test.ts", `${FRONT_DOOR}/tests/cli.test.ts`],
  [
    "tests/add-on-start-up.test.ts",
    `${FRONT_DOOR}/tests/add-on-start-up.test.ts`,
  ],
  [
    "tests/changeset-action.test.ts",
    `${REPOSITORY_CHECKS}/tests/changeset-action.test.ts`,
  ],
  [
    "tests/pointer-skills.test.ts",
    `${REPOSITORY_CHECKS}/tests/pointer-skills.test.ts`,
  ],
  [
    "tests/entry-files.test.ts",
    `${REPOSITORY_CHECKS}/tests/entry-files.test.ts`,
  ],
  [
    "tests/git-fixture.test.ts",
    `${REPOSITORY_CHECKS}/tests/git-fixture.test.ts`,
  ],
  [
    "tests/support/git-fixture.ts",
    `${REPOSITORY_CHECKS}/tests/support/git-fixture.ts`,
  ],
  ["scripts/test-run.ts", `${TEST_SUPPORT}/src/test-run.ts`],
  [
    "tests/support/test-run-report.ts",
    `${TEST_SUPPORT}/src/test-run-report.ts`,
  ],
  [
    "tests/support/test-run-folder.ts",
    `${TEST_SUPPORT}/src/test-run-folder.ts`,
  ],
  [
    "tests/support/quiet-test-output.ts",
    `${TEST_SUPPORT}/src/quiet-passing-tests.ts`,
  ],
  [
    "tests/support/loopback-connect-probe.ts",
    `${TEST_SUPPORT}/src/loopback-connect-probe.ts`,
  ],
  [
    "tests/support/test-folder.ts",
    `${TEST_SUPPORT}/tests/support/test-folder.ts`,
  ],
  [
    "tests/support/bounded-wait.ts",
    `${TEST_SUPPORT}/tests/support/bounded-wait.ts`,
  ],
  ["scripts/kernel-pin.ts", `${REPOSITORY_CHECKS_SOURCE}/kernel-pin.ts`],
  ["scripts/build-bundles.ts", `${REPOSITORY_CHECKS_SOURCE}/build-bundles.ts`],
]);

export function workspacePathOf(
  path: string,
  frontDoorPackage: FrontDoorPackage,
): string {
  const mapped = PATH_MAP.get(path) ?? path;
  return mapped.startsWith(`${FRONT_DOOR}/`)
    ? `${frontDoorPackage}${mapped.slice(FRONT_DOOR.length)}`
    : mapped;
}

const OVERLAY_TARGETS: ReadonlyMap<string, string> = new Map([
  [".github/workflows/hosted-check.yml", ".github/workflows/ci.yml"],
  ["check-test-counts.ts", "scripts/check-test-counts.ts"],
  ["pointer-skill-pin.ts", "scripts/pointer-skill-pin.ts"],
]);

export function overlayTargetOf(
  path: string,
  frontDoorPackage: FrontDoorPackage,
): string {
  return workspacePathOf(OVERLAY_TARGETS.get(path) ?? path, frontDoorPackage);
}

export function kernelLockfilePathOf(layout: Layout): string {
  return layout.kind === "workspace"
    ? WORKSPACE_KERNEL_LOCKFILE
    : KERNEL_LOCKFILE;
}

const packageNameOf = (frontDoorPackage: FrontDoorPackage) =>
  `@repo/${frontDoorPackageName(frontDoorPackage)}`;

export function workspaceLockfileOf(
  lockfile: string,
  frontDoorPackage: FrontDoorPackage,
): string {
  return lockfile
    .replaceAll(packageNameOf(FRONT_DOOR), () =>
      packageNameOf(frontDoorPackage),
    )
    .replaceAll(`${FRONT_DOOR}"`, () => `${frontDoorPackage}"`);
}
