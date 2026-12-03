import type { TemplateUpgradeGateProblem } from "./template-upgrade-gates.ts";

const AGENT_LINT_LINE = /^([^\s:$][^:]*):(\d+)\s+([a-z@][^\s]*)\s+(.+)$/;

export function parseAgentEslintProblems(
  checkOutput: string,
  normalizePath: (file: string) => string,
): readonly TemplateUpgradeGateProblem[] | undefined {
  const problems = checkOutput.split(/\r?\n/).flatMap((line) => {
    const match = AGENT_LINT_LINE.exec(line);
    if (match === null) return [];
    return [
      Object.freeze({
        gate: "lint" as const,
        code: match[3] ?? "lint",
        path: normalizePath(match[1] ?? ""),
        message: `line ${match[2] ?? ""}: ${match[4] ?? ""}`,
      }),
    ];
  });
  return problems.length > 0 ? Object.freeze(problems) : undefined;
}
