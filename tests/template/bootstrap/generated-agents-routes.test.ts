import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  checkRoutesBlock,
  generatedNamesCommand,
  namingRoutesBlock,
  turborepoBlock,
} from "../../../src/bootstrap/agents-routes.ts";
import {
  checkRoutesBlockName,
  namingRoutesBlockName,
} from "../../../scripts/check-standards-block.ts";
import {
  markedBlockOf,
  markedBlockRecord,
} from "../../../scripts/marked-block.ts";
import {
  ROOT,
  bootstrapCliFixture,
  invokeIn,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

const turborepoBlockName = "turborepo-agent-rules";

async function bootstrapped(name: string): Promise<string> {
  const destination = join(temporaryRoot(), name);
  const result = await invokeIn(ROOT, process.env, [
    "--destination",
    destination,
    "--source-packet",
    "https://example.test/packets/x.md",
    "--json",
  ]);
  expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  return destination;
}

const run = (destination: string) =>
  runIn(destination, ["run", "--silent", "check:standards-block"], {});

test(
  "Bootstrap writes the generated variant of both route blocks and Turborepo's block, and records the two route hashes",
  async () => {
    const destination = await bootstrapped("routes-written");
    const text = await readFile(join(destination, "AGENTS.md"), "utf8");
    expect(markedBlockOf(text, checkRoutesBlockName)).toBe(checkRoutesBlock());
    expect(markedBlockOf(text, namingRoutesBlockName)).toBe(
      namingRoutesBlock(generatedNamesCommand),
    );
    expect(markedBlockOf(text, turborepoBlockName)).toBe(turborepoBlock());
    expect(text).not.toContain("test:area");
    const stamp: unknown = JSON.parse(
      await readFile(join(destination, ".template.json"), "utf8"),
    );
    expect(Reflect.get(Object(stamp), "checkRoutesBlockSha256")).toBe(
      markedBlockRecord(checkRoutesBlock()),
    );
    expect(Reflect.get(Object(stamp), "namingRoutesBlockSha256")).toBe(
      markedBlockRecord(namingRoutesBlock(generatedNamesCommand)),
    );
    expect(await readFile(join(destination, "GLOSSARY.md"), "utf8")).toContain(
      "run `domain-modeling`",
    );
  },
  processWatchdog(1),
);

test(
  "RB.a a generated repository's own check passes its blocks, refuses a differing END marker, changed owner text and a route naming a missing command, and passes text outside the blocks",
  async () => {
    const destination = await bootstrapped("routes-command");
    const file = join(destination, "AGENTS.md");
    const text = await readFile(file, "utf8");
    expect(await run(destination)).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: "",
    });
    await writeFile(file, `${text}\nThis repository's own text.\n`);
    expect(await run(destination)).toEqual({
      exitCode: 0,
      stderr: "",
      stdout: "",
    });
    await writeFile(
      file,
      text.replace(
        `<!-- END:${checkRoutesBlockName} -->`,
        `<!-- END:${checkRoutesBlockName}-x -->`,
      ),
    );
    expect(await run(destination)).toEqual({
      exitCode: 1,
      stderr: `AGENTS.md: The ${checkRoutesBlockName} block needs exactly one whole line <!-- BEGIN:${checkRoutesBlockName} --> and one whole line <!-- END:${checkRoutesBlockName} -->, and has 1 and 0. Repair: restore the block; put repository rules outside it.\n`,
      stdout: "",
    });
    await writeFile(
      file,
      text.replace("`taxonomy-design`", "`glossary-design`"),
    );
    expect(await run(destination)).toEqual({
      exitCode: 1,
      stderr: `AGENTS.md: The ${namingRoutesBlockName} block differs from the block recorded for it. Repair: restore the block; put repository rules outside it.\n`,
      stdout: "",
    });
    await writeFile(file, text);
    const manifestFile = join(destination, "package.json");
    const manifest = await readFile(manifestFile, "utf8");
    await writeFile(
      manifestFile,
      manifest.replace('"check:names":', '"check:name-list":'),
    );
    expect(await run(destination)).toEqual({
      exitCode: 1,
      stderr:
        "AGENTS.md: The block names bun run check:names, and package.json has no script check:names. Repair: name a script the repository has, or add the script.\n",
      stdout: "",
    });
  },
  processWatchdog(1),
);
