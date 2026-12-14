import type { Rule } from "eslint";

declare const kernelTestRules: {
  readonly rules: Readonly<Record<string, Rule.RuleModule>>;
};

export default kernelTestRules;
