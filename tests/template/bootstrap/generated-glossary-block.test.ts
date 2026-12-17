import { expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { glossaryBlock } from "../../../scripts/check-standards-block.ts";
import { markedBlockOf } from "../../../scripts/marked-block.ts";
import {
  ROOT,
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  runIn,
  stageGeneratedRepository,
} from "../../support/bootstrap-cli-fixture.ts";
import { git, gitEnv } from "../../support/git-fixture.ts";
import { linkTemplatePackagesAndKernel } from "../../support/kernel-sibling.ts";
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();
const adrHeading = "**ADR**:";

function entryOf(text: string, source: string): string {
  const lines = text.split("\n");
  const start = lines.indexOf(adrHeading);
  if (start === -1)
    throw new Error(
      `${source} has no ${adrHeading} line. Repair: restore the ADR entry.`,
    );
  const end = lines.indexOf("", start);
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
}

async function bootstrapped(name: string): Promise<string> {
  const destination = join(temporaryRoot(), name);
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/source",
      "--json",
    ),
    `bootstrap ${name}`,
  );
  linkTemplatePackagesAndKernel(destination);
  stageGeneratedRepository(destination);
  git(destination, "commit", "--quiet", "-m", "base");
  return destination;
}

test("the generated glossary's Marked block defines ADR exactly as the template's glossary does", async () => {
  const generated = markedBlockOf(
    await readFile(
      join(ROOT, "generated-repository/settings/GLOSSARY.md"),
      "utf8",
    ),
    glossaryBlock.block,
  );
  const template = await readFile(join(ROOT, "GLOSSARY.md"), "utf8");
  expect(entryOf(generated, "the generated glossary block")).toBe(
    entryOf(template, "GLOSSARY.md"),
  );
});

test(
  "a generated repository's names check accepts names that use ADR, and refuses them once the block's ADR entry is gone",
  async () => {
    const destination = await bootstrapped("adr-names");
    const paths = ["docs/adr.md", "scripts/adr.ts"];
    await mkdir(join(destination, "docs"), { recursive: true });
    await writeFile(join(destination, "docs/adr.md"), "# Decisions\n");
    await writeFile(join(destination, "scripts/adr.ts"), "export {};\n");
    git(destination, "add", "--", ...paths);
    const names = async () => {
      const run = await runIn(
        destination,
        ["run", "--silent", "check:names", "--staged"],
        gitEnv,
      );
      return { exitCode: run.exitCode, stderr: run.stderr };
    };
    expect(await names()).toEqual({ exitCode: 0, stderr: "" });

    const glossary = join(destination, "GLOSSARY.md");
    const text = await readFile(glossary, "utf8");
    await writeFile(glossary, text.replace(`${adrHeading}\n`, ""));
    git(destination, "add", "--", "GLOSSARY.md");
    const refused = await names();
    expect(refused.exitCode, refused.stderr).toBe(1);
    for (const path of paths)
      expect(refused.stderr).toContain(
        `${path} uses "adr", which no glossary term uses.`,
      );
  },
  processWatchdog(2),
);

test(
  "a generated repository's own check refuses a hand edit inside the glossary's Marked block, and passes a word added above it",
  async () => {
    const destination = await bootstrapped("glossary-block-edits");
    const glossary = join(destination, "GLOSSARY.md");
    const text = await readFile(glossary, "utf8");
    const run = () =>
      runIn(destination, ["run", "--silent", "check:standards-block"], {});
    expect(await run()).toEqual({ exitCode: 0, stderr: "", stdout: "" });
    await writeFile(
      glossary,
      text.replace(
        "### Domain words\n",
        "### Domain words\n\n**Zorb**:\nA word this repository owns.\n",
      ),
    );
    expect(await run()).toEqual({ exitCode: 0, stderr: "", stdout: "" });
    await writeFile(glossary, text.replace("hard-to-reverse", "hard-to-undo"));
    expect(await run()).toEqual({
      exitCode: 1,
      stderr: `GLOSSARY.md: The ${glossaryBlock.block} block differs from the block recorded for it. Repair: restore the block; put repository rules outside it.\n`,
      stdout: "",
    });
  },
  processWatchdog(2),
);
