import {
  checkRoutesBlockName,
  namingRoutesBlockName,
  upgradeRoutesBlockName,
} from "../../scripts/check-standards-block.ts";
import { endMarker, startBlockMarker } from "../../scripts/marked-block.ts";

const turborepoBlockName = "turborepo-agent-rules";

function blockOf(name: string, lines: readonly string[]): string {
  return [startBlockMarker(name), ...lines, endMarker(name)].join("\n");
}

export function checkRoutesBlock(): string {
  return blockOf(checkRoutesBlockName, [
    "",
    "## Check routes",
    "",
    "- Apply safe lint fixes: `bunx eslint . --fix --fix-type layout,suggestion` (never `problem` fixes); preview with `--fix-dry-run -f json`.",
    "- Before adding a file: `bunx fallow guard --format json --quiet <path>` names the architecture zone and rules that apply to it.",
    '- Opening a pull request: run `bunx fallow decision-surface --base origin/main --format json --quiet` and write its questions in the Decision section of the body, headed "Decisions in this change".',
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
