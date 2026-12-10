export type FailedTask = {
  readonly packageName: string;
  readonly task: string;
  readonly logFile: string;
};

export type ReportedTask = FailedTask & { readonly logMissing: boolean };

const summaryLine = /^Summary:\s+(.+\.json)\s*$/m;
const rootPackageName = "//";

export const quietFlags = ["--output-logs=errors-only", "--summarize"] as const;

export function summaryFileOf(output: string): string | undefined {
  return summaryLine.exec(output)?.[1];
}

function own(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Object.getOwnPropertyDescriptor(value, key)?.value
    : undefined;
}

export function failedTasksOf(summary: unknown): FailedTask[] {
  const tasks = own(summary, "tasks");
  if (!Array.isArray(tasks)) return [];
  const listed: readonly unknown[] = tasks;
  return listed.flatMap((task) => {
    const exitCode = own(own(task, "execution"), "exitCode");
    const logFile = own(task, "logFile");
    const packageName = own(task, "package");
    if (typeof exitCode !== "number" || exitCode === 0) return [];
    return [
      {
        packageName:
          typeof packageName === "string" ? packageName : rootPackageName,
        task: String(own(task, "task")),
        logFile: typeof logFile === "string" ? logFile : "",
      },
    ];
  });
}
