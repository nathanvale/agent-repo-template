import type { Rule } from "eslint";

export declare const signalEntries: readonly {
  readonly path: string;
  readonly reason: string;
}[];

declare const entryRules: {
  readonly rules: Readonly<Record<string, Rule.RuleModule>>;
};

export default entryRules;
