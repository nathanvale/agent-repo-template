import { publicDeclarations } from "../../../scripts/public-declarations.ts";
import { readPublicSurface } from "../../../scripts/public-surface.ts";
import { expect, test } from "bun:test";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  runIn,
  runCommand,
  parsePackage,
  ROOT,
} from "../../support/bootstrap-cli-fixture.ts";
import { git, gitEnv, initRepository } from "../../support/git-fixture.ts";
import { linkTemplatePackagesAndKernel } from "../../support/kernel-sibling.ts";
import { generatedCheckBound, processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

async function bootstrapRepository(committed = true): Promise<string> {
  const destination = join(temporaryRoot(), "repo");
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/source",
      "--json",
    ),
    "bootstrap names check",
  );
  linkTemplatePackagesAndKernel(destination);
  initRepository(destination);
  const paths = git(
    destination,
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  )
    .split("\0")
    .filter(Boolean);
  git(destination, "add", "--", ...paths);
  if (committed) git(destination, "commit", "--quiet", "-m", "base");
  git(destination, "config", "core.hooksPath", ".githooks");
  return destination;
}

test(
  "Bootstrap ships the names and file-size checks from their shared owner",
  async () => {
    const destination = await bootstrapRepository();
    for (const file of [
      "check-names.ts",
      "check-file-size.ts",
      "check-standards-block.ts",
      "marked-block.ts",
      "glossary.ts",
      "glossary-map.ts",
      "lint-rule-file-names.ts",
      "repository-glossary.ts",
      "glossary-additions.ts",
      "glossary-ownership.ts",
      "name-words.ts",
      "name-moves.ts",
      "plain-words.ts",
      "public-surface.ts",
      "public-declarations.ts",
      "surface-match.ts",
      "staged-texts.ts",
      "package-lister.ts",
      "kernel-pin.ts",
      "repository.ts",
      "git-environment.ts",
      "process-runner.ts",
    ]) {
      expect(await readFile(join(destination, "scripts", file), "utf8")).toBe(
        await readFile(join(ROOT, "scripts", file), "utf8"),
      );
    }
    const surface = readPublicSurface(
      await readFile(join(destination, "public-surface.json"), "utf8"),
    );
    const texts = new Map(
      await Promise.all(
        ["src/cli.ts", "src/commands.ts"].map(
          async (path) =>
            [path, await readFile(join(destination, path), "utf8")] as const,
        ),
      ),
    );
    expect(surface.templateDeclarations).toEqual(
      publicDeclarations(destination, texts, surface).map(
        ({ path, declaration }) => `${path}#${declaration}`,
      ),
    );
    const scripts = parsePackage(
      await readFile(join(destination, "package.json"), "utf8"),
    ).scripts;
    expect(scripts["check:branch"]).toContain(
      'bun run check:names --against "${BASE:-origin/main}"',
    );
    expect(await readFile(join(destination, "AGENTS.md"), "utf8")).toContain(
      "look in the glossary first",
    );
  },
  processWatchdog(2),
);

test.each(["src/zorb.ts", "src/zorb/test.ts", "symbol"])(
  "generated names check refuses %s until its glossary owns the word",
  async (path) => {
    const destination = await bootstrapRepository();
    const file = path === "symbol" ? "src/commands.ts" : path;
    await mkdir(join(destination, file, ".."), { recursive: true });
    const original =
      path === "symbol" ? await readFile(join(destination, file), "utf8") : "";
    await writeFile(
      join(destination, file),
      `${original}\nexport const zorb = 1;\n`,
    );
    const cliPath = join(destination, "src/cli.ts");
    const importPath =
      path === "symbol" ? "./commands.ts" : `./${path.slice("src/".length)}`;
    await writeFile(
      cliPath,
      `${await readFile(cliPath, "utf8")}\nimport { zorb } from "${importPath}";\nvoid zorb;\n`,
    );
    git(destination, "add", "--", file, "src/cli.ts");
    const refused = await runCommand(
      destination,
      ["git", "commit", "-m", "feat: add word"],
      { ...process.env, ...gitEnv },
    );
    expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).not.toBe(0);
    expect(refused.stderr).toContain("zorb");
    const against = await runIn(
      destination,
      ["run", "check:names", "--against", "HEAD"],
      gitEnv,
    );
    expect(against.exitCode, `${against.stderr}${against.stdout}`).toBe(1);
    expect(against.stderr).toContain("zorb");
    const glossary = await readFile(join(destination, "GLOSSARY.md"), "utf8");
    await writeFile(
      join(destination, "GLOSSARY.md"),
      `${glossary}\n**Zorb**:\nA word used by this test.\n`,
    );
    git(destination, "add", "--", "GLOSSARY.md");
    requireSuccess(
      await runIn(
        destination,
        ["run", "check:names", "--against", "HEAD"],
        gitEnv,
      ),
      "glossary admits new word",
    );
    requireSuccess(
      await runCommand(
        destination,
        ["git", "commit", "-m", "feat: add glossary word"],
        { ...process.env, ...gitEnv },
      ),
      "hook admits glossary word",
    );
  },
  processWatchdog(2),
);

test(
  "generated check refuses tracked text above 5000 tokens",
  async () => {
    const destination = await bootstrapRepository();
    await writeFile(join(destination, "README.md"), "word ".repeat(5001));
    const refused = await runIn(
      destination,
      ["run", "check"],
      gitEnv,
      generatedCheckBound,
    );
    expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(1);
    expect(refused.stderr).toContain("5000-token limit");
  },
  processWatchdog(2, 1),
);

test("generated check includes every check gate the template runs", async () => {
  function reached(
    scripts: Record<string, string>,
    name: string,
    seen = new Set<string>(),
  ): Set<string> {
    if (seen.has(name)) return seen;
    seen.add(name);
    for (const [, child = ""] of (scripts[name] ?? "").matchAll(
      /bun run (?:--silent )?([\w:.-]+)/g,
    ))
      reached(scripts, child, seen);
    return seen;
  }
  const root = parsePackage(await readFile(join(ROOT, "package.json"), "utf8"));
  const generated = parsePackage(
    await readFile(
      join(ROOT, "generated-repository/settings/package.json"),
      "utf8",
    ),
  );
  const covered = reached(generated.scripts, "check");
  expect(
    [...reached(root.scripts, "check")].filter(
      (name) => name.startsWith("check:") && !covered.has(name),
    ),
  ).toEqual([]);
});

test(
  "generated names check reads staged terms from a mapped context glossary",
  async () => {
    const destination = await bootstrapRepository();
    await mkdir(join(destination, "context"));
    await writeFile(
      join(destination, "context/GLOSSARY.md"),
      "# Context glossary\n\n**Zorb**:\nA context word.\n\n**Context**:\nThis domain's context.\n",
    );
    await writeFile(join(destination, "zorb.ts"), "export const zorb = 1;\n");
    const map = await readFile(join(destination, "GLOSSARY-MAP.md"), "utf8");
    await writeFile(
      join(destination, "GLOSSARY-MAP.md"),
      `${map}\n[Context glossary](context/GLOSSARY.md)\n`,
    );
    git(
      destination,
      "add",
      "--",
      "GLOSSARY-MAP.md",
      "context/GLOSSARY.md",
      "zorb.ts",
    );
    requireSuccess(
      await runIn(
        destination,
        ["run", "check:names", "--against", "HEAD"],
        gitEnv,
      ),
      "mapped glossary admits word",
    );
    requireSuccess(
      await runIn(destination, ["run", "check:names", "--staged"], gitEnv),
      "staged mapped glossary admits word",
    );
  },
  processWatchdog(2),
);

test.each(["file", "symbol"])(
  "the initial commit refuses an unknown %s and admits its glossary term",
  async (kind) => {
    const destination = await bootstrapRepository(false);
    const file = kind === "file" ? "src/zorb.ts" : "src/commands.ts";
    const original =
      kind === "file" ? "" : await readFile(join(destination, file), "utf8");
    await writeFile(
      join(destination, file),
      `${original}\nexport const zorb = 1;\n`,
    );
    git(destination, "add", "--", file);
    const refused = await runCommand(
      destination,
      ["git", "commit", "-m", "feat: first commit"],
      { ...process.env, ...gitEnv },
    );
    expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(1);
    expect(refused.stderr).toContain("zorb");
    const glossary = await readFile(join(destination, "GLOSSARY.md"), "utf8");
    await writeFile(
      join(destination, "GLOSSARY.md"),
      `${glossary}\n**Zorb**:\nThis repository's word.\n`,
    );
    git(destination, "add", "--", "GLOSSARY.md");
    requireSuccess(
      await runCommand(
        destination,
        ["git", "commit", "-m", "feat: first glossary word"],
        { ...process.env, ...gitEnv },
      ),
      "initial glossary term passes",
    );
  },
  processWatchdog(2),
);

test(
  "generated repository that grows recorded-hits/eslint-suppressions.json fails the growth check",
  async () => {
    const destination = await bootstrapRepository();
    await writeFile(
      join(destination, "recorded-hits/eslint-suppressions.json"),
      `${JSON.stringify({ "src/cli.ts": { "no-console": { count: 1 } } }, null, 2)}\n`,
    );
    const refused = await runIn(
      destination,
      ["run", "check:names", "--against", "HEAD"],
      gitEnv,
    );
    expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(1);
    expect(refused.stderr).toContain("recorded-hits/eslint-suppressions.json");
    expect(refused.stderr).toContain("so this change widens what lint admits");
  },
  processWatchdog(2),
);
