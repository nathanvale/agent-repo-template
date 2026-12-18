const templateRequiredName =
  /(?:^|\/)(?:refusal-entry\.ts|strict-text\.ts|branch-changes\.ts|tests|tests\/support|tests\/support\/test-folder\.ts|src\/shared)$/;

export function isTemplateRequiredName(path: string): boolean {
  return templateRequiredName.test(path);
}
