import { resolve } from "node:path";
import type { cliCauses } from "../shared/causes.ts";
import { checkoutRoot } from "../shared/programs.ts";
import { fileFixtureSeam } from "./fixture-file-seam.ts";
import {
  commandSeam,
  type RepositoryTarget,
  resolveRepositoryTarget,
  type SettingsSeam,
} from "./github-seam.ts";
import type { SettingsRefusal, SettingsRefusalKind } from "./settings-apply.ts";
import {
  formatRepairTargetFlags,
  type RepairTargetFlags,
} from "./settings-refusal.ts";

export const inspectRefusalCause = {
  "not-authenticated": "DOMAIN_REPOSITORY_SETTINGS_NOT_AUTHENTICATED",
  "not-admin": "DOMAIN_REPOSITORY_SETTINGS_NOT_ADMIN",
  "plan-limit": "DOMAIN_REPOSITORY_SETTINGS_PLAN_LIMIT",
  "duplicate-ruleset": "DOMAIN_REPOSITORY_SETTINGS_DUPLICATE_RULESET",
  "candidate-ruleset": "DOMAIN_REPOSITORY_SETTINGS_CANDIDATE_RULESET",
  "unreadable-field": "DOMAIN_REPOSITORY_SETTINGS_UNREADABLE_FIELD",
  "merge-method-conflict": "DOMAIN_REPOSITORY_SETTINGS_MERGE_CONFLICT",
  "unmanaged-rules": "DOMAIN_REPOSITORY_SETTINGS_UNMANAGED_RULES",
  "readback-mismatch": "DOMAIN_REPOSITORY_SETTINGS_API_FAILED",
  "rule-suites-forbidden": "DOMAIN_REPOSITORY_SETTINGS_RULE_SUITES_FORBIDDEN",
  "invalid-definition": "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION",
  "api-failed": "DOMAIN_REPOSITORY_SETTINGS_API_FAILED",
} as const satisfies Record<SettingsRefusalKind, keyof typeof cliCauses>;

export function repairFlagsFromInput(input: {
  readonly "--root"?: string | undefined;
  readonly "--repo"?: string | undefined;
  readonly "--fixtures"?: string | undefined;
}): RepairTargetFlags {
  return {
    repo: input["--repo"],
    root: input["--root"],
    fixtures: input["--fixtures"],
  };
}

export function formatRefusalMessage(
  refusal: SettingsRefusal,
  repairFlags?: RepairTargetFlags,
): string {
  const repair = formatRepairTargetFlags(refusal.repair, repairFlags);
  return `${refusal.message} Repair: ${repair}`;
}

export type ResolvedCommandInput =
  | {
      readonly ok: true;
      readonly root: string;
      readonly slug: {
        readonly repositoryOwner: string;
        readonly name: string;
      };
      readonly seam: SettingsSeam;
    }
  | {
      readonly ok: false;
      readonly causeCode:
        | "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN"
        | "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION";
      readonly message: string;
      readonly bindings?: { readonly repo: string; readonly root: string };
    };

export function resolveCommandInput(
  input: {
    readonly "--root"?: string | undefined;
    readonly "--repo"?: string | undefined;
    readonly "--fixtures"?: string | undefined;
  },
  seamOverride?: SettingsSeam,
): ResolvedCommandInput {
  const root = resolve(input["--root"] ?? checkoutRoot);
  let slug: RepositoryTarget | undefined;
  try {
    slug = resolveRepositoryTarget(root, input["--repo"]);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN",
      message: detail.includes("Repair:")
        ? detail
        : `Cannot read repository.json: ${detail}. Repair: fix repository.json or pass --repo owner/name.`,
    };
  }
  if (slug === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_REPOSITORY_SETTINGS_REPOSITORY_UNKNOWN",
      message:
        "Cannot determine GitHub repository owner/name. Repair: pass --repo owner/name or set a GitHub origin remote.",
    };
  if (seamOverride !== undefined)
    return { ok: true, root, slug, seam: seamOverride };
  if (input["--fixtures"] !== undefined) {
    const fixturePath = resolve(input["--fixtures"]);
    try {
      return { ok: true, root, slug, seam: fileFixtureSeam(fixturePath) };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        causeCode: "DOMAIN_REPOSITORY_SETTINGS_INVALID_DEFINITION",
        message: `Cannot load fixtures from ${fixturePath}: ${detail}. Repair: pass a readable JSON file to --fixtures.`,
        bindings: {
          repo: `${slug.repositoryOwner}/${slug.name}`,
          root,
        },
      };
    }
  }
  return { ok: true, root, slug, seam: commandSeam(root) };
}
