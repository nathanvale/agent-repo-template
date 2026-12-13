import type { Rule } from "eslint";

declare const gitEnvironmentRules: {
  readonly rules: Readonly<Record<string, Rule.RuleModule>>;
};

export default gitEnvironmentRules;
