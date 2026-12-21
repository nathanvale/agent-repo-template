import { expect, test } from "bun:test";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  bundleEntry,
  bundleOutput,
  bundleRepository,
  runScript,
} from "../../support/bundles-fixture.ts";
import { ownedFolders } from "../../support/fixture-files.ts";
import { processWatchdog } from "../../support/process.ts";

const folder = ownedFolders();
const limitBytes = 64 * 1_048_576;
const outputFolder = dirname(bundleOutput);
const rebuild = "then run bun run build:bundles.";
const docs =
  "(https://github.com/nathanvale/agent-repo-template/blob/main/docs/refusals/build-bundles.md)";

function repository(): string {
  return realpathSync(
    bundleRepository(folder("bundles-refusals-"), {
      bundles: { [bundleOutput]: bundleEntry },
    }),
  );
}

const plantFile = (root: string) => {
  mkdirSync(join(root, outputFolder), { recursive: true });
  writeFileSync(join(root, bundleOutput), "kept\n");
};

const unreadableOutputs = [
  {
    label: "is larger than the bundle limit",
    plant: (root: string) => {
      plantFile(root);
      truncateSync(join(root, bundleOutput), limitBytes + 1);
    },
    cause: () =>
      `is ${limitBytes + 1} bytes, above the ${limitBytes} byte limit.`,
  },
  {
    label: "is a symbolic link",
    plant: (root: string) => {
      mkdirSync(join(root, outputFolder), { recursive: true });
      symlinkSync("../src/main.ts", join(root, bundleOutput));
    },
    cause: () => "is a symbolic link.",
  },
  {
    label: "is a folder",
    plant: (root: string) => {
      mkdirSync(join(root, bundleOutput), { recursive: true });
    },
    cause: () => "is not a regular file.",
  },
  {
    label: "sits in a linked folder",
    plant: (root: string) => {
      symlinkSync("src", join(root, outputFolder));
    },
    remove: outputFolder,
    cause: (root: string) =>
      `crosses linked folder ${join(root, outputFolder)}.`,
  },
  {
    label: "sits under a file",
    plant: (root: string) => {
      writeFileSync(join(root, outputFolder), "");
    },
    remove: outputFolder,
    cause: (root: string) =>
      `has non-folder ancestor ${join(root, outputFolder)}.`,
  },
  {
    label: "has a hard link",
    plant: (root: string) => {
      plantFile(root);
      linkSync(join(root, bundleOutput), join(root, "other.mjs"));
    },
    cause: () => "is a hard link (link count 2).",
  },
];

test.each(unreadableOutputs)(
  "an output that $label is refused with its own cause, and removing what it names clears it",
  async ({ plant, cause, remove = bundleOutput }) => {
    const root = repository();
    plant(root);
    for (const script of ["build:bundles", "check:bundles"] as const)
      expect(await runScript(root, script)).toEqual({
        exit: 2,
        stdout: "",
        stderr: `build-bundles: ${bundleOutput} ${cause(root)} Repair: remove it, ${rebuild} ${docs}\n`,
      });
    rmSync(join(root, remove), { recursive: true });
    expect((await runScript(root, "build:bundles")).exit).toBe(0);
  },
  processWatchdog(3),
);

test(
  "a bundle at the byte limit is written and verified, and one byte more is refused before writing",
  async () => {
    const root = repository();
    const text = join(root, dirname(bundleEntry), "long.txt");
    const output = join(root, bundleOutput);
    writeFileSync(
      join(root, bundleEntry),
      'import long from "./long.txt";\nconsole.log(long);\n',
    );
    writeFileSync(text, "x");
    expect((await runScript(root, "build:bundles")).exit).toBe(0);
    const fill = limitBytes - statSync(output).size + 1;
    writeFileSync(text, "x".repeat(fill));
    expect(await runScript(root, "build:bundles")).toEqual({
      exit: 0,
      stdout: `Built 1 bundle; rewrote ${bundleOutput}.\n`,
      stderr: "",
    });
    expect(statSync(output).size).toBe(limitBytes);
    expect((await runScript(root, "check:bundles")).exit).toBe(0);
    writeFileSync(output, "kept\n");
    writeFileSync(text, "x".repeat(fill + 1));
    for (const script of ["build:bundles", "check:bundles"] as const)
      expect(await runScript(root, script)).toEqual({
        exit: 2,
        stdout: "",
        stderr: `build-bundles: ${bundleEntry} builds to ${limitBytes + 1} bytes, over the ${limitBytes} byte limit for a bundle. Repair: make ${bundleEntry} import less, ${rebuild} ${docs}\n`,
      });
    expect(readFileSync(output, "utf8")).toBe("kept\n");
  },
  processWatchdog(5),
);

test(
  "a bundle over the byte limit stops the build before an earlier bundle is rewritten",
  async () => {
    const oversizedEntry = "tools/zebra/src/main.ts";
    const root = realpathSync(
      bundleRepository(folder("bundles-refusals-"), {
        bundles: {
          [bundleOutput]: bundleEntry,
          "tools/zebra/dist/cli.mjs": oversizedEntry,
        },
      }),
    );
    plantFile(root);
    mkdirSync(join(root, dirname(oversizedEntry)), { recursive: true });
    writeFileSync(
      join(root, dirname(oversizedEntry), "long.txt"),
      "x".repeat(limitBytes),
    );
    writeFileSync(
      join(root, oversizedEntry),
      'import long from "./long.txt";\nconsole.log(long);\n',
    );
    const run = await runScript(root, "build:bundles");
    expect(run.exit).toBe(2);
    expect(run.stderr).toStartWith(
      `build-bundles: ${oversizedEntry} builds to `,
    );
    expect(readFileSync(join(root, bundleOutput), "utf8")).toBe("kept\n");
  },
  processWatchdog(1),
);
