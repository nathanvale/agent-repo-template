import { resolve } from "node:path";
import {
  fileFixtureSeam,
  commandSeam,
  resolveRepositoryTarget,
} from "./repository-settings/github-seam.ts";
import {
  applyRepositorySettings,
  readRuleSuites,
  planRepositorySettings,
} from "./repository-settings/settings-apply.ts";
import { formatDriftLine } from "./repository-settings/settings-drift.ts";

const usage =
  "Usage: bun run repo-settings [--plan | --apply | --explain] [--repo owner/name] [--root path] [--fixtures path] [--json]";

function parseArguments(args: readonly string[]) {
  let mode: "plan" | "apply" | "explain" = "plan";
  let repo: string | undefined;
  let root = resolve(import.meta.dir, "..");
  let fixtures: string | undefined;
  let json = false;
  let help = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--help" || arg === "-h") help = true;
    else if (arg === "--plan") mode = "plan";
    else if (arg === "--apply") mode = "apply";
    else if (arg === "--explain") mode = "explain";
    else if (arg === "--json") json = true;
    else if (arg === "--repo") {
      index += 1;
      repo = args[index];
    } else if (arg === "--root") {
      index += 1;
      const next = args[index];
      if (next !== undefined) root = resolve(next);
    } else if (arg === "--fixtures") {
      index += 1;
      const next = args[index];
      if (next !== undefined) fixtures = resolve(next);
    } else {
      process.stderr.write(`Unknown option ${String(arg)}. ${usage}\n`);
      return undefined;
    }
  }
  return { mode, repo, root, fixtures, json, help };
}

async function main(): Promise<number> {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed === undefined) return 2;
  if (parsed.help) {
    process.stdout.write(`${usage}\n`);
    return 0;
  }

  const slug = resolveRepositoryTarget(parsed.root, parsed.repo);
  if (slug === undefined) {
    process.stderr.write(
      "Cannot determine GitHub repository owner/name. Repair: pass --repo owner/name or configure a GitHub origin remote.\n",
    );
    return 3;
  }

  const seam =
    parsed.fixtures !== undefined
      ? fileFixtureSeam(parsed.fixtures)
      : commandSeam(parsed.root);

  if (parsed.mode === "explain") {
    const explained = await readRuleSuites(seam, slug);
    if (!explained.ok) {
      process.stderr.write(
        `${explained.message} Repair: ${explained.repair}\n`,
      );
      return 3;
    }
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(explained, null, 2)}\n`);
      return 0;
    }
    for (const suite of explained.suites) {
      for (const evaluation of suite.evaluations) {
        process.stdout.write(
          `suite ${String(suite.id)} ref=${suite.ref} ruleset=${evaluation.rulesetName} rule=${evaluation.ruleType} result=${evaluation.result}\n`,
        );
      }
    }
    return 0;
  }

  if (parsed.mode === "apply") {
    const applied = await applyRepositorySettings(parsed.root, seam, slug);
    if (!applied.ok) {
      process.stderr.write(`${applied.message} Repair: ${applied.repair}\n`);
      return 3;
    }
    if (parsed.json) {
      process.stdout.write(`${JSON.stringify(applied, null, 2)}\n`);
      return 0;
    }
    process.stdout.write(
      `Applied ${String(applied.applied)} setting change(s) to ${slug.repositoryOwner}/${slug.name}.\n`,
    );
    return 0;
  }

  const planned = await planRepositorySettings(parsed.root, seam, slug);
  if (!planned.ok) {
    process.stderr.write(`${planned.message} Repair: ${planned.repair}\n`);
    return 3;
  }
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(planned, null, 2)}\n`);
    return planned.plan.differences.length === 0 ? 0 : 1;
  }
  for (const diff of planned.plan.differences) {
    process.stdout.write(`${formatDriftLine(diff)}\n`);
  }
  for (const warning of planned.plan.warnings) {
    process.stdout.write(`WARN: ${warning}\n`);
  }
  for (const item of planned.plan.manualChecklist) {
    process.stdout.write(`Manual checklist: ${item}\n`);
  }
  return planned.plan.differences.length === 0 ? 0 : 1;
}

process.exitCode = await main();
