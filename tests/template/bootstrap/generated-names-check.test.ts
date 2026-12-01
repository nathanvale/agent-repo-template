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
import { processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

async function bootstrapRepository(): Promise<string> {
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
  git(destination, "commit", "--quiet", "-m", "base");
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
      "glossary.ts",
      "glossary-map.ts",
      "glossary-additions.ts",
      "glossary-ownership.ts",
      "name-words.ts",
      "name-moves.ts",
      "plain-words.ts",
      "public-surface.ts",
      "public-declarations.ts",
      "surface-match.ts",
      "staged-texts.ts",
      "repository.ts",
      "process-runner.ts",
    ]) {
      expect(await readFile(join(destination, "scripts", file), "utf8")).toBe(
        await readFile(join(ROOT, "scripts", file), "utf8"),
      );
    }
    const scripts = parsePackage(
      await readFile(join(destination, "package.json"), "utf8"),
    ).scripts;
    expect(scripts["check:pr"]).toContain(
      'bun run check:names --against "${BASE:-origin/main}"',
    );
    expect(await readFile(join(destination, "AGENTS.md"), "utf8")).toContain(
      "look in the glossary first",
    );
  },
  processWatchdog(2),
);

test.each(["zorb.ts", "zorb/test.ts", "symbol"])(
  "generated names check refuses %s until its glossary owns the word",
  async (path) => {
    const destination = await bootstrapRepository();
    const file = path === "symbol" ? "src/commands.ts" : path;
    await mkdir(join(destination, file, ".."), { recursive: true });
    const original =
      path === "symbol" ? await readFile(join(destination, file), "utf8") : "";
    await writeFile(
      join(destination, file),
      `${original}\n${path === "symbol" ? "export const zorb = 1;" : ""}\n`,
    );
    git(destination, "add", "--", file);
    const refused = await runCommand(
      destination,
      ["git", "commit", "-m", "test: add word"],
      { ...process.env, ...gitEnv },
    );
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain("zorb");
    const against = await runIn(
      destination,
      ["run", "check:names", "--against", "HEAD"],
      gitEnv,
    );
    expect(against.exitCode).toBe(1);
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
        ["git", "commit", "-m", "test: add glossary word"],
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
    const refused = await runIn(destination, ["run", "check"], gitEnv);
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("5000-token limit");
  },
  processWatchdog(2),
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
