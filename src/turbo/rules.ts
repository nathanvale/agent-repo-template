export type FailedTask = {
  readonly packageName: string;
  readonly task: string;
  readonly logFile: string;
};

export type ReportedTask = FailedTask & { readonly logMissing: boolean };

export function hasReadableLog(
  task: FailedTask & { readonly logMissing?: boolean },
): boolean {
  return task.logFile !== "" && task.logMissing !== true;
}

const summaryLine = /^Summary:\s+(.+\.json)\s*$/m;
const colourCode = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`,
  "g",
);
const totalsLine = /^\s*(Tasks:|Cached:|Time:|>>> FULL TURBO)/;
const messageLimit = 1_900;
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

function plainText(output: string): string {
  return output.replace(colourCode, "");
}

export function totalsOf(output: string): string {
  return plainText(output)
    .split("\n")
    .filter((line) => totalsLine.test(line))
    .map((line) => line.trim().replace(/\s+/g, " "))
    .join("; ");
}

function oneLine(text: string): string {
  return plainText(text).replace(/\s+/g, " ").trim();
}

export function failureWords(
  failed: readonly (FailedTask & { readonly logMissing?: boolean })[],
  note: string | null,
): string {
  if (failed.length === 0)
    return note ?? "turbo named no failed task (one may have been interrupted)";
  return failed
    .map(
      ({ packageName, task, logFile, logMissing }) =>
        `${packageName}#${task} (log: ${logFile === "" ? "none" : logFile}${logMissing === true ? " (missing)" : ""})`,
    )
    .join("; ");
}

const detailLimit = 500;

export function missingMessage(
  invocation: string,
  detail: string,
  repair: string,
): string {
  const head = "Cannot run ";
  const shortDetail =
    detail.length > detailLimit
      ? `...${detail.slice(detail.length - detailLimit)}`
      : detail;
  const tail = `: ${shortDetail}. Repair: ${repair}`;
  const room = messageLimit - head.length - tail.length;
  const shortInvocation =
    invocation.length > room
      ? `${invocation.slice(0, Math.max(room - 3, 0))}...`
      : invocation;
  return `${head}${shortInvocation}${tail}`;
}

export function boundedMessage(
  lead: string,
  output: string,
  repair: string,
): string {
  const tail = `. Repair: ${repair}`;
  const leadLimit = messageLimit - tail.length;
  const shortLead =
    lead.length > leadLimit / 2 ? `${lead.slice(0, leadLimit / 2)}...` : lead;
  const room =
    messageLimit - shortLead.length - tail.length - ". Output: ...".length;
  const flat = oneLine(output);
  if (room <= 0 || flat === "") return `${shortLead}${tail}`;
  const excerpt =
    flat.length > room ? `...${flat.slice(flat.length - room)}` : flat;
  return `${shortLead}. Output: ${excerpt}${tail}`;
}
