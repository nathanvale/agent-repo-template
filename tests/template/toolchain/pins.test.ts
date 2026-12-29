import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  checkToolchain,
  checkWorkflowFiles,
  readToolchain,
} from "../../../scripts/check-toolchain.ts";
import {
  fakeMiseAdapter,
  miseVersionLiteral,
  readRealMiseLock,
  readRealMiseToml,
} from "../../support/mise-fixture.ts";
import { testFolder } from "../../support/test-folder.ts";

const root = join(import.meta.dir, "../../..");
const projects: string[] = [];

afterAll(() => {
  for (const project of projects)
    rmSync(project, { recursive: true, force: true });
});

function repositoryWith(files: Record<string, string>): string {
  const repository = testFolder("pins-");
  projects.push(repository);
  for (const [path, content] of Object.entries({
    "mise.toml": readRealMiseToml(),
    "mise.lock": readRealMiseLock(),
    ...files,
  })) {
    mkdirSync(dirname(join(repository, path)), { recursive: true });
    writeFileSync(join(repository, path), content);
  }
  return repository;
}

const VALID_MISE_STEPS = [
  "      - id: mise-install",
  "        uses: jdx/mise-action@v5",
  "        with:",
  '          version: "2026.12.4"',
  "          cache: false",
  "      - name: Report mise lock mismatch (D15)",
  "        if: failure() && steps.mise-install.outcome == 'failure'",
  "        run: |",
  '          echo "D15: mise setup failed. Check the mise-install step output above; if mise.lock is out of date, run: mise lock bun --platform linux-x64,linux-arm64,macos-arm64" >&2',
  "          exit 1",
].join("\n");

test("every template workflow uses jdx/mise-action@v5 matching min_version with cache: false, D15 step, and no bun-version", async () => {
  const config = readToolchain({ miseToml: readRealMiseToml() });
  expect(config.ok).toBe(true);
  if (!config.ok) return;
  expect<string>(config.pin).toBe("1.4.5");
  expect<string>(config.minVersion).toBe("2026.12.4");

  const findings = await checkToolchain({ root, mise: fakeMiseAdapter() });
  if (Bun.version === config.pin) expect(findings).toEqual([]);
  else expect(findings.map(({ id }) => id)).toEqual(["D5"]);

  const generatedWorkflows = [
    "generated-repository/hosted-check/ci.yml",
    "generated-repository/hosted-check/mutation.yml",
    "generated-repository/copilot-setup/copilot-setup-steps.yml",
    "generated-repository/overlay/.github/workflows/hosted-check.yml",
  ].map((file) => ({
    file,
    content: readFileSync(join(root, file), "utf8"),
  }));
  expect(checkWorkflowFiles(generatedWorkflows, config.minVersion)).toEqual([]);
});

test("both turbo.json files list all four mise files in globalDependencies", () => {
  for (const path of [
    "turbo.json",
    "generated-repository/settings/turbo.json",
  ]) {
    const parsed: unknown = JSON.parse(readFileSync(join(root, path), "utf8"));
    const deps: unknown =
      typeof parsed === "object" && parsed !== null
        ? Reflect.get(parsed, "globalDependencies")
        : undefined;
    expect(deps).toContain("mise.toml");
    expect(deps).toContain("mise.lock");
    expect(deps).toContain(".config/mise.toml");
    expect(deps).toContain(".config/mise.lock");
  }
});

test("a workflow with a bun-version: line fails D12", async () => {
  const repo = repositoryWith({
    ".github/workflows/ci.yml": [
      "jobs:",
      "  build:",
      "    steps:",
      "      - uses: oven-sh/setup-bun@v2",
      "        with:",
      "          bun-version: 1.4.5",
      "",
    ].join("\n"),
  });
  const findings = await checkToolchain({
    root: repo,
    mise: fakeMiseAdapter(),
    includeSupportFloor: false,
  });
  expect(findings.some((finding) => finding.id === "D12")).toBe(true);
});

test("a .yaml workflow with jdx/mise-action@v5 and D15 passes", async () => {
  const repo = repositoryWith({
    ".github/workflows/release.yaml": `jobs:\n  build:\n    steps:\n${VALID_MISE_STEPS}\n`,
  });
  const findings = await checkToolchain({
    root: repo,
    mise: fakeMiseAdapter(),
    includeSupportFloor: false,
  });
  expect(findings).toEqual([]);
});

test("composite action using setup-bun fails D12", () => {
  const findings = checkWorkflowFiles(
    [
      {
        file: ".github/actions/setup/action.yml",
        content:
          "runs:\n  using: composite\n  steps:\n    - uses: oven-sh/setup-bun@v2\n      with:\n        bun-version: 1.4.5\n",
      },
    ],
    miseVersionLiteral("2026.12.4"),
  );
  expect(findings.some((finding) => finding.id === "D12")).toBe(true);
});
