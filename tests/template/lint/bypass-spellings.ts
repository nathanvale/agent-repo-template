import { extraRuleBypassRows } from "./bypass-spellings-extra.ts";
import {
  coreRuleBypassRows,
  primaryRuleBypassRows,
} from "./bypass-spellings-rows.ts";

export const bypassCategories = [
  "destructuring",
  "bracketAccess",
  "templateLiteralKey",
  "globalPrefix",
  "aliasByAssignment",
  "importAlias",
  "defaultOrNamespaceImport",
  "dynamicImport",
  "multiLineCall",
  "optionalChaining",
  "configExemption",
] as const;

export type BypassCategory = (typeof bypassCategories)[number];

export type BypassSample =
  | string
  | { readonly code: string; readonly filePath?: string };

export type BypassCell =
  | { readonly samples: readonly [BypassSample, ...BypassSample[]] }
  | { readonly notApplicable: string }
  | { readonly knownGap: { readonly sample: string; readonly owner: string } };

export type BypassRow = {
  readonly ruleId: string;
  readonly filePath: string;
  readonly syntaxOnly?: boolean;
  readonly cells: Readonly<Record<BypassCategory, BypassCell>>;
};

export type MatcherBypassRow = {
  readonly matcher: string;
  readonly categories: Readonly<Record<string, string>>;
};

export const ruleBypassRows: readonly BypassRow[] = [
  ...primaryRuleBypassRows,
  ...extraRuleBypassRows,
];

export { coreRuleBypassRows };

export const allRuleBypassRows: readonly BypassRow[] = [
  ...ruleBypassRows,
  ...coreRuleBypassRows,
];

export const matcherBypassRows: readonly MatcherBypassRow[] = [
  {
    matcher: "src/source-layout/",
    categories: {
      dynamicImportLines:
        "move:unchanged refuses non-import changes on dynamic import(...) lines and admits pure specifier rewrites",
      multiLineImports:
        "move:unchanged handles multi-line static import blocks without hiding non-import edits",
    },
  },
  {
    matcher: "src/template-upgrade/hosted-check.ts",
    categories: {
      shellSeparators:
        "findHostedCheckMissingSteps splits &, ;, &&, and || separators instead of collapsing adjacent commands",
      bunRunCwd:
        "findHostedCheckMissingSteps does not let bun run --cwd <dir> cover a root check step",
    },
  },
  {
    matcher: "scripts/check-names.ts",
    categories: {
      modeParity:
        "given paths, --staged, --tool-call, and --against <base> give the same verdict for committed, staged, and working-tree names",
      proseModeParity:
        "given paths, --staged, --tool-call, and --against <base> give the same prose-gate verdict for Markdown files",
    },
  },
  {
    matcher: "scripts/public-surface.ts",
    categories: {
      independentRootEntries:
        "workspacePackageProblems checks each independent root entry on its own so one covered entry never hides another",
    },
  },
];
