import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  formatRefusalLine,
  runCheckInProcessFunctions,
} from "../../../generated-repository/scripts/check-in-process-functions.ts";
import { IN_PROCESS_FUNCTIONS_FILE } from "../../../generated-repository/scripts/in-process-functions-report.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";

const folder = ownedFolders();

function changedRepository(): { readonly root: string; readonly base: string } {
  const root = folder("in-process-report-");
  initRepository(root);
  commitIn(root, "base", { "src/a.ts": "export {};\n" });
  const base = git(root, "rev-parse", "HEAD");
  commitIn(root, "change a", { "src/a.ts": "export const a = 1;\n" });
  return { root, base };
}

function runGate(
  root: string,
  base: string,
  extraArgs: readonly string[] = [],
): { readonly code: number; readonly stderr: string } {
  const chunks: string[] = [];
  const code = runCheckInProcessFunctions(
    ["--base", base, "--root", root, ...extraArgs],
    {
      cwd: root,
      env: gitEnv,
      writeStderr: (text) => chunks.push(text),
    },
  );
  return { code, stderr: chunks.join("") };
}

const testRunRepair = (
  report: string,
  coverageFolder: string,
  command: string,
) => ({
  missing: `run ${command} to write ${report}, then run bun run check:in-process-functions again.`,
  unreadable: `remove ${coverageFolder} and run ${command}, then run bun run check:in-process-functions again.`,
  leftover: `remove ${coverageFolder} and run ${command}, then run bun run check:in-process-functions again.`,
});

test.each([
  {
    report: ".coverage/lcov.info",
    args: [],
    ...testRunRepair(".coverage/lcov.info", ".coverage", "bun run test"),
  },
  {
    report: "./.coverage/lcov.info",
    args: ["--report", "./.coverage/lcov.info"],
    ...testRunRepair(".coverage/lcov.info", ".coverage", "bun run test"),
  },
  {
    report: "packages/demo/.coverage/lcov.info",
    args: ["--report", "packages/demo/.coverage/lcov.info"],
    ...testRunRepair(
      "packages/demo/.coverage/lcov.info",
      "packages/demo/.coverage",
      "bunx turbo run test --force",
    ),
  },
  {
    report: "shards/one.info",
    args: ["--report", "shards/one.info"],
    missing:
      "write a coverage report file at shards/one.info with the command that makes it, then run the same bun run check:in-process-functions command again.",
    unreadable:
      "write shards/one.info again with the command that makes it, then run the same bun run check:in-process-functions command again.",
    leftover:
      'remove "shards/.one.info.1.tmp", then write shards/one.info again with the command that makes it, then run the same bun run check:in-process-functions command again.',
  },
])(
  "a refused report at $report is repaired at that path",
  ({ report, args, missing, unreadable, leftover }) => {
    const { root, base } = changedRepository();
    const refused = () => runGate(root, base, args).stderr;
    expect(refused()).toBe(
      `${formatRefusalLine({
        kind: "missing-report",
        cause: `coverage report ${report} is missing or unreadable (ENOENT: no such file or directory, open '${join(root, report)}'). A missing report is never read as nothing changed.`,
        repair: missing,
      })}\n`,
    );
    write(root, report, "SF:src/a.ts\n");
    expect(refused()).toContain("is malformed");
    expect(refused()).toContain(`Repair: ${unreadable} (`);
    writeFileSync(join(root, report), new Uint8Array([0xff]));
    expect(refused()).toContain("is not valid UTF-8");
    expect(refused()).toContain(`Repair: ${unreadable} (`);
    const slash = report.lastIndexOf("/") + 1;
    write(root, `${report.slice(0, slash)}.${report.slice(slash)}.1.tmp`, "");
    expect(refused()).toContain("leftover temporary file(s)");
    expect(refused()).toContain(`Repair: ${leftover} (`);
  },
);

test.each(["--reason", "--approved"])(
  "refuses a blank %s when recording, and writes no list",
  (flag) => {
    const { root, base } = changedRepository();
    write(
      root,
      ".coverage/lcov.info",
      "TN:\nSF:src/a.ts\nFNF:2\nFNH:1\nend_of_record\n",
    );
    const result = runGate(root, base, ["--record", flag, " \t"]);
    expect(result.code, result.stderr).toBe(1);
    expect(result.stderr).toContain(`missing value for ${flag}`);
    expect(existsSync(join(root, IN_PROCESS_FUNCTIONS_FILE))).toBe(false);
  },
);

test("each generated layout has the test command its report repair names", () => {
  const read = (path: string): unknown =>
    JSON.parse(readFileSync(join(import.meta.dir, "../../..", path), "utf8"));
  expect(read("generated-repository/settings/package.json")).toHaveProperty(
    "scripts.test",
  );
  expect(read("generated-repository/overlay/package.json")).toHaveProperty(
    "scripts.test",
    null,
  );
  expect(read("generated-repository/overlay/package.json")).toHaveProperty(
    ["scripts", "test:quick"],
    expect.stringContaining("turbo run test"),
  );
});
