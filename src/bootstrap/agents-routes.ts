import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  checkRoutesBlockName,
  namingRoutesBlockName,
  upgradeRoutesBlockName,
} from "../../scripts/check-standards-block.ts";
import { endMarker, startBlockMarker } from "../../scripts/marked-block.ts";
import { CliError } from "../shared/cli-error.ts";

const turborepoBlockName = "turborepo-agent-rules";

function blockOf(name: string, lines: readonly string[]): string {
  return [startBlockMarker(name), ...lines, endMarker(name)].join("\n");
}

const languageServerRoute =
  "- Edit-time type errors for one file, before saving: TypeScript's language server, `tsc --lsp --stdio`, with pull diagnostics (`textDocument/diagnostic`); your harness's setup starts it; the template does not. Fallback: `bun check --no-script` or `bun run check`.";

const templateOnlyRoutes: readonly string[] = [
  "- Fresh worktree: `bun install --frozen-lockfile && bun run setup --no-tasks`.",
];

function readManifestJson(manifestPath: string): unknown {
  let text: string;
  try {
    text = readFileSync(manifestPath, "utf8");
  } catch (error) {
    throw new CliError(
      "manifest_unreadable",
      `cannot read ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
      `restore ${manifestPath} in the template repository`,
      1,
      false,
    );
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CliError(
      "manifest_invalid_json",
      `${manifestPath} is not valid JSON`,
      `restore ${manifestPath} in the template repository`,
      1,
      false,
    );
  }
}

function nativeCompilerPin(manifestPath: string): string | undefined {
  const parsed = readManifestJson(manifestPath);
  const devDependencies: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "devDependencies")
      : undefined;
  const pin: unknown =
    typeof devDependencies === "object" && devDependencies !== null
      ? Reflect.get(devDependencies, "@typescript/native")
      : undefined;
  return typeof pin === "string" && pin !== "" ? pin : undefined;
}

function languageServerPinMatches(root: string): boolean {
  const templatePin = nativeCompilerPin(join(root, "package.json"));
  const generatedPin = nativeCompilerPin(
    join(root, "generated-repository/settings/package.json"),
  );
  return templatePin !== undefined && templatePin === generatedPin;
}

export function checkRoutesBlock(
  variant: "template" | "generated" = "generated",
  root: string = resolve(import.meta.dir, "..", ".."),
): string {
  const languageServer =
    variant === "template" || languageServerPinMatches(root);
  return blockOf(checkRoutesBlockName, [
    "",
    "## Check routes",
    "",
    "- Types only: `bun check --no-script` (Bun's own type checker, agent-friendly output; without the flag Bun runs this repository's check script instead).",
    ...(languageServer ? [languageServerRoute] : []),
    "- What will my change rerun, with reasons, without running it: `bunx turbo query affected --tasks build test --exit-code`. Exit 1 means affected tasks were found, 0 means none, and 2 means an error.",
    "- Where the packages and their tasks are: `bunx turbo ls --output=json`.",
    "- Run only what my change affects: `bunx turbo run build test --affected`.",
    variant === "template"
      ? "- Test output: passing test bodies print nothing, not even their `console.log` (hooks still print); coverage goes to `.coverage/lcov.info`; the Hosted check uploads each shard's JUnit report as `test-results-<shard>` (`gh run download <run> -n test-results-1`)."
      : "- Test output: passing test bodies print nothing, not even their `console.log` (hooks still print); coverage goes to `.coverage/lcov.info`; the Hosted check uploads the JUnit report as `test-results` (`gh run download <run> -n test-results`).",
    "- Apply safe lint fixes: `bunx eslint . --fix --fix-type layout,suggestion` (never `problem` fixes); preview with `--fix-dry-run -f json`.",
    "- Did my change add code problems, weaken a test or add a suppression? `bunx fallow audit --format json --quiet --explain` (changed files only; `bun run check` runs the same audit against the merge base with `origin/main`, and the commit hook runs it on the staged tree).",
    "- Before adding a file: `bunx fallow guard --format json --quiet <path>` names the architecture zone and rules that apply to it.",
    '- Opening a pull request: run `bunx fallow decision-surface --base origin/main --format json --quiet` and write its questions in the Decision section of the body, headed "Decisions in this change".',
    "- Fallow recorded hits live in `recorded-hits/`. `bun run check` fails when a fixed finding keeps its entry (repair: `bunx fallow baselines prune`), and the Hosted check fails a pull request that adds one.",
    "- Why a package is installed: `bun why <package>`.",
    "- Urgent patch inside the 3-day wait: `bun update <package> --minimum-release-age-excludes=<package>` (a plain `bun install` keeps the version `bun.lock` already records).",
    ...(variant === "template" ? templateOnlyRoutes : []),
    "",
  ]);
}

export function namingRoutesBlock(): string {
  return blockOf(namingRoutesBlockName, [
    "",
    "## Naming routes",
    "",
    "- While designing, run `domain-modeling`: it finds the terms and records them in `GLOSSARY.md`.",
    "- To structure or audit the glossary (one preferred term per concept, synonyms on _Avoid_), run `taxonomy-design`.",
    "",
  ]);
}

export function upgradeRoutesBlock(): string {
  return blockOf(upgradeRoutesBlockName, [
    "",
    "## Template upgrades",
    "",
    "`.template.json` is this repository's stamp: the template commit it was made from (`templateRevision`) and the records of the template's Marked blocks. A Template upgrade reads it from the committed HEAD and rewrites it, so never edit it by hand.",
    "",
    "Take a Template upgrade from a checkout of the template (nathanvale/agent-repo-template), not from here, with PATH set to this repository's folder. Preview first, then apply onto a branch:",
    "",
    "```sh",
    "bun run upgrade plan --repository PATH",
    "bun run upgrade apply --repository PATH",
    "```",
    "",
    "The template's `docs/template-upgrade.md` is the guide. A Template upgrade does not move the kernel Pin; `bun run pin:move <kernel commit> --repository PATH`, also from the template checkout, does.",
    "",
  ]);
}

export function turborepoBlock(): string {
  return blockOf(turborepoBlockName, [
    "",
    "# This is NOT the Turborepo you know",
    "",
    "Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p \"require.resolve('turbo/package.json')\"` from a workspace that depends on `turbo`.",
    "",
    "Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.",
    "",
    'This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": true` in the root `turbo.json` or `turbo.jsonc` to opt in; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.',
  ]);
}
