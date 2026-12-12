import type { Rule } from "eslint";

declare const testApiRules: {
  readonly rules: Readonly<Record<string, Rule.RuleModule>>;
};

export default testApiRules;
