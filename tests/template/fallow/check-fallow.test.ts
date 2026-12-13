import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const repository = join(import.meta.dir, "../../..");
const script = join(repository, "generated-repository/scripts/check-fallow.ts");
const folder = ownedFolders();
const passLine =
  "quality:fallow: no new Fallow issues. Run bun run quality:fallow for the full report.\n";

function seededReports(seed: number, count: number): readonly string[] {
  let state = seed;
  const next = (): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state;
  };
  const pieces = ['{"kind":"combined"', "é", "日本", "\n", '"', "\\", " ", "x"];
  return Array.from({ length: count }, (_, index) => {
    const size = index === 0 ? 300_000 : next() % 2_000;
    return Array.from(
      { length: size },
      () => pieces[next() % pieces.length],
    ).join("");
  });
}

function folderWhoseFallowPrints(report: string, code: number): string {
  const root = folder("check-fallow-");
  write(root, "report.txt", report);
  write(
    root,
    "emit.ts",
    'process.stdout.write(require("node:fs").readFileSync("report.txt"));\nprocess.stderr.write("stand-in diagnostic\\n");\nprocess.exitCode = Number(require("node:fs").readFileSync("code.txt", "utf8"));\n',
  );
  write(root, "code.txt", String(code));
  write(
    root,
    "package.json",
    `${JSON.stringify({ name: "stand-in", scripts: { "quality:fallow": "bun emit.ts" } })}\n`,
  );
  return root;
}

async function runCheck(root: string) {
  return await spawnBounded([process.execPath, script], { cwd: root });
}

const drawn = seededReports(222, 4);

describe("the check command's Fallow step", () => {
  test(
    "a pass prints one line in place of the report, and keeps Fallow's standard error",
    async () => {
      for (const report of drawn) {
        const run = await runCheck(folderWhoseFallowPrints(report, 0));
        expect(run).toEqual({
          stdout: passLine,
          stderr: "stand-in diagnostic\n",
          exit: 0,
        });
      }
    },
    processWatchdog(drawn.length),
  );

  test(
    "a failure writes the whole report unchanged and exits with Fallow's code",
    async () => {
      const codes = [1, 2, 7, 1];
      for (const [index, report] of drawn.entries()) {
        const code = codes[index] ?? 1;
        const run = await runCheck(folderWhoseFallowPrints(report, code));
        expect(run).toEqual({
          stdout: report,
          stderr: "stand-in diagnostic\n",
          exit: code,
        });
      }
    },
    processWatchdog(drawn.length),
  );

  test("the generated static check runs Fallow through this step", () => {
    const manifest = JSON.parse(
      readFileSync(
        join(repository, "generated-repository/settings/package.json"),
        "utf8",
      ),
    ) as { scripts: Record<string, string> };
    const steps = manifest.scripts["check:static"] ?? "";
    expect(steps).toContain(
      "bun --no-install scripts/check-fallow.ts && bun run --silent quality:fallow:test-only-exports",
    );
    expect(steps).not.toContain("bun run --silent quality:fallow &&");
  });
});
