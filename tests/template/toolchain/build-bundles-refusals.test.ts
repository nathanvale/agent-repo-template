import { expect, test } from "bun:test";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  realpathSync,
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

const unreadableOutputs = [
  {
    label: "is larger than the bundle limit",
    plant: (root: string) => {
      mkdirSync(join(root, outputFolder), { recursive: true });
      writeFileSync(join(root, bundleOutput), "");
      truncateSync(join(root, bundleOutput), limitBytes + 1);
    },
    refusal: () =>
      `${bundleOutput} is over the ${limitBytes} byte limit for a bundle. Repair: remove it, ${rebuild}`,
  },
  {
    label: "is a symbolic link",
    plant: (root: string) => {
      mkdirSync(join(root, outputFolder), { recursive: true });
      symlinkSync("../src/main.ts", join(root, bundleOutput));
    },
    refusal: (root: string) =>
      `${bundleOutput} is a symbolic link. Repair: replace the link with a regular file inside ${root}, ${rebuild}`,
  },
  {
    label: "sits in a linked folder",
    plant: (root: string) => {
      symlinkSync("src", join(root, outputFolder));
    },
    refusal: (root: string) =>
      `${bundleOutput} crosses linked folder ${join(root, outputFolder)}. Repair: replace the symbolic link with a real folder inside ${root}, ${rebuild}`,
  },
  {
    label: "has a hard link",
    plant: (root: string) => {
      mkdirSync(join(root, outputFolder), { recursive: true });
      writeFileSync(join(root, bundleOutput), "kept\n");
      linkSync(join(root, bundleOutput), join(root, "other.mjs"));
    },
    refusal: () =>
      `${bundleOutput} is a hard link (link count 2). Repair: replace it with a copy, or remove the other link, ${rebuild}`,
  },
];

test.each(unreadableOutputs)(
  "an output that $label is refused with its own cause and repair",
  async ({ plant, refusal }) => {
    const root = repository();
    plant(root);
    for (const script of ["build:bundles", "check:bundles"] as const)
      expect(await runScript(root, script)).toEqual({
        exit: 2,
        stdout: "",
        stderr: `build-bundles: ${refusal(root)} ${docs}\n`,
      });
  },
  processWatchdog(2),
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
