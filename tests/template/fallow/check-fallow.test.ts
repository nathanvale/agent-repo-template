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

type DrawnCase = {
  readonly name: string;
  readonly report: string;
  readonly code: number;
};

function seededCases(options: {
  readonly seed: number;
  readonly sizes: readonly number[];
  readonly codes: readonly number[];
}): readonly DrawnCase[] {
  let state = options.seed >>> 0;
  const next = (): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return state >>> 8;
  };
  const pieces = ['{"kind":"combined"', "é", "日本", "\n", '"', "\\", " ", "x"];
  return options.sizes.map((size, index) => {
    const report = Array.from(
      { length: size },
      () => pieces[next() % pieces.length],
    ).join("");
    const code = options.codes[index % options.codes.length] ?? 1;
    return {
      name: `report ${index} (${report.length} characters)`,
      report,
      code,
    };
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

const drawn = seededCases({
  seed: 222,
  sizes: [0, 1, 1_500, 40_000],
  codes: [1, 2, 7, 1],
});

describe("the check command's Fallow step", () => {
  test.each(drawn)(
    "a pass prints one line in place of the report, and keeps Fallow's standard error: $name",
    async ({ report }) => {
      const run = await runCheck(folderWhoseFallowPrints(report, 0));
      expect(run).toEqual({
        stdout: passLine,
        stderr: "stand-in diagnostic\n",
        exit: 0,
      });
    },
    processWatchdog(1),
  );

  test.each(drawn)(
    "a failure writes the whole report unchanged and exits with Fallow's code: $name, code $code",
    async ({ report, code }) => {
      const run = await runCheck(folderWhoseFallowPrints(report, code));
      expect(run).toEqual({
        stdout: report,
        stderr: "stand-in diagnostic\n",
        exit: code,
      });
    },
    processWatchdog(1),
  );

  test("the generated static check runs Fallow through this step", () => {
    const manifest = JSON.parse(
      readFileSync(
        join(repository, "generated-repository/settings/package.json"),
        "utf8",
      ),
    ) as { scripts: Record<string, string> };
    const steps = manifest.scripts["check:static"] ?? "";
    expect(steps).toContain("bun --no-install scripts/check-fallow.ts &&");
    expect(steps).not.toContain("bun run --silent quality:fallow &&");
  });
});
