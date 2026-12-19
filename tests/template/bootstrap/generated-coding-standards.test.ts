import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  markedBlockOf,
  markedBlockProblems,
  markedBlockRecord,
} from "../../../scripts/marked-block.ts";
import { STANDARDS_BLOCK } from "../../../src/shared/recipe.ts";
import {
  ROOT,
  bootstrapCliFixture,
  invokeIn,
  parsePackage,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

test(
  "Bootstrap writes the template's coding standards block and records its hash, and a hand edit inside it is refused",
  async () => {
    const destination = join(temporaryRoot(), "standards-example");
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
    const file = join(destination, "CODING_STANDARDS.md");
    const text = await readFile(file, "utf8");
    const template = await readFile(join(ROOT, "CODING_STANDARDS.md"), "utf8");
    const block = markedBlockOf(template, STANDARDS_BLOCK).replace(
      `<!-- BEGIN:${STANDARDS_BLOCK} -->\n`,
      `<!-- BEGIN:${STANDARDS_BLOCK} -->\n\nBootstrap wrote this block, and the Template upgrade rewrites it; a check refuses a hand edit inside it. Write this repository's own lines above or below it.\n`,
    );
    expect(block).toContain("Bootstrap wrote this block");
    expect(markedBlockOf(text, STANDARDS_BLOCK)).toBe(block);
    const stamp: unknown = JSON.parse(
      await readFile(join(destination, ".template.json"), "utf8"),
    );
    const recorded: unknown = Reflect.get(
      Object(stamp),
      "codingStandardsBlockSha256",
    );
    expect(recorded).toBe(markedBlockRecord(block));
    expect(
      markedBlockProblems(text, STANDARDS_BLOCK, String(recorded)),
    ).toEqual([]);
    await writeFile(file, `${text}\nThis repository's own rule.\n`);
    expect(
      markedBlockProblems(
        await readFile(file, "utf8"),
        STANDARDS_BLOCK,
        String(recorded),
      ),
    ).toEqual([]);
    await writeFile(file, text.replace("| T1 ", "| T1 (edited) "));
    expect(
      markedBlockProblems(
        await readFile(file, "utf8"),
        STANDARDS_BLOCK,
        String(recorded),
      ),
    ).toEqual([
      `The ${STANDARDS_BLOCK} block differs from the block recorded for it. Repair: restore the block; put repository rules outside it.`,
    ]);
  },
  processWatchdog(1),
);

test(
  "SB.a a generated repository's own check refuses a hand edit inside the block, and passes an edit outside it",
  async () => {
    const destination = join(temporaryRoot(), "standards-command");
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
    const scripts = parsePackage(
      await readFile(join(destination, "package.json"), "utf8"),
    ).scripts;
    expect(scripts?.["check"]).toStartWith("bun run check:static && ");
    expect(scripts?.["check:static"]).toStartWith(
      "bun run check:standards-block && ",
    );
    const file = join(destination, "CODING_STANDARDS.md");
    const text = await readFile(file, "utf8");
    const run = () =>
      runIn(destination, ["run", "--silent", "check:standards-block"], {});
    expect(await run()).toEqual({ exitCode: 0, stderr: "", stdout: "" });
    await writeFile(file, `${text}\nThis repository's own rule.\n`);
    expect(await run()).toEqual({ exitCode: 0, stderr: "", stdout: "" });
    await writeFile(file, text.replace("| T1 ", "| T1 (edited) "));
    expect(await run()).toEqual({
      exitCode: 1,
      stderr: `CODING_STANDARDS.md: The ${STANDARDS_BLOCK} block differs from the block recorded for it. Repair: restore the block; put repository rules outside it.\n`,
      stdout: "",
    });
  },
  processWatchdog(1),
);
