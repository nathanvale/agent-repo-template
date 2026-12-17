import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  runFallowCheck,
  trimUtf8Boundary,
} from "../../../generated-repository/scripts/check-fallow.ts";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const repository = join(import.meta.dir, "../../..");
const script = join(repository, "generated-repository/scripts/check-fallow.ts");
const folder = ownedFolders();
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
    "a pass prints nothing on standard output, and keeps Fallow's standard error: $name",
    async ({ report }) => {
      const run = await runCheck(folderWhoseFallowPrints(report, 0));
      expect(run).toEqual({
        stdout: "",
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

  test("a truncated report fails nonzero with a Repair line even when Fallow exits 0", async () => {
    const root = folderWhoseFallowPrints("abcdef0123456789", 0);
    const stdoutChunks: Uint8Array[] = [];
    const stderrChunks: string[] = [];
    const code = await runFallowCheck(root, process.env, {
      maxBytes: 8,
      writeStdout: (data) => {
        stdoutChunks.push(data);
      },
      writeStderr: (text) => {
        stderrChunks.push(text);
      },
    });
    expect(code).toBe(1);
    expect(Buffer.concat(stdoutChunks).toString("utf8")).toBe("abcdef01");
    expect(stderrChunks.join("")).toContain("passed 8 bytes and was cut");
    expect(stderrChunks.join("")).toContain("Repair:");
  });

  test("truncation backs up over split multibyte UTF-8 characters without producing U+FFFD", async () => {
    const root = folderWhoseFallowPrints("ab日本cd", 1);
    const stdoutChunks: Uint8Array[] = [];
    const stderrChunks: string[] = [];
    const code = await runFallowCheck(root, process.env, {
      maxBytes: 4,
      writeStdout: (data) => {
        stdoutChunks.push(data);
      },
      writeStderr: (text) => {
        stderrChunks.push(text);
      },
    });
    const decoded = new TextDecoder().decode(Buffer.concat(stdoutChunks));
    expect(code).toBe(1);
    expect(decoded).toBe("ab");
    expect(decoded).not.toContain("\uFFFD");
    expect(stderrChunks.join("")).toContain("Repair:");
  });

  test("trimUtf8Boundary preserves complete multibyte sequences and drops incomplete tails", () => {
    const encoded = new TextEncoder().encode("aé日😀");
    for (let cut = 0; cut <= encoded.byteLength; cut += 1) {
      const trimmed = trimUtf8Boundary(encoded.subarray(0, cut));
      const decoded = new TextDecoder().decode(trimmed);
      expect(decoded, `cut=${cut}`).not.toContain("\uFFFD");
    }
    expect(
      new TextDecoder().decode(trimUtf8Boundary(encoded.subarray(0, 3))),
    ).toBe("aé");
    expect(
      new TextDecoder().decode(trimUtf8Boundary(encoded.subarray(0, 5))),
    ).toBe("aé");
    expect(
      new TextDecoder().decode(trimUtf8Boundary(encoded.subarray(0, 6))),
    ).toBe("aé日");
    expect(
      new TextDecoder().decode(trimUtf8Boundary(encoded.subarray(0, 9))),
    ).toBe("aé日");
    expect(new TextDecoder().decode(trimUtf8Boundary(encoded))).toBe("aé日😀");
  });

  test("the generated static check runs Fallow through this step", () => {
    const manifest = JSON.parse(
      readFileSync(
        join(repository, "generated-repository/settings/package.json"),
        "utf8",
      ),
    ) as { scripts: Record<string, string> };
    const steps = manifest.scripts["check:static"] ?? "";
    expect(manifest.scripts["quality:fallow:check"]).toBe(
      "bun --no-install scripts/check-fallow.ts",
    );
    expect(steps).toContain("bun run --silent quality:fallow:check &&");
    expect(steps).not.toContain("bun run --silent quality:fallow &&");
  });
});
