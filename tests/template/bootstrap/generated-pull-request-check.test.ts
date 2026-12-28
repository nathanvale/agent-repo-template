import { expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  bootstrapCliFixture,
  invoke,
  requireSuccess,
  parsePackage,
  runIn,
} from "../../support/bootstrap-cli-fixture.ts";
import {
  commitIn,
  git,
  gitEnv,
  initRepository,
} from "../../support/git-fixture.ts";
import { generatedCheckBound, processWatchdog } from "../../support/process.ts";

const temporaryRoot = bootstrapCliFixture();

async function bootstrapRepository(
  layout: readonly string[] = [],
): Promise<string> {
  const destination = join(temporaryRoot(), "repo");
  requireSuccess(
    await invoke(
      "--destination",
      destination,
      "--source-packet",
      "https://example.test/source",
      ...layout,
      "--json",
    ),
    "bootstrap pull request check",
  );
  requireSuccess(
    await runIn(destination, ["install", "--frozen-lockfile"], {}),
    "install pull request check",
  );
  initRepository(destination);
  const paths = git(
    destination,
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
  )
    .split("\0")
    .filter((path) => path !== "");
  git(destination, "add", "--", ...paths);
  git(destination, "commit", "--quiet", "-m", "base");
  git(
    destination,
    "update-ref",
    "refs/remotes/origin/main",
    git(destination, "rev-parse", "HEAD"),
  );
  return destination;
}

const output = (run: { readonly stderr: string; readonly stdout: string }) =>
  `${run.stderr}${run.stdout}`;
const patchChangeset = async (destination: string) =>
  `---\n${JSON.stringify(parsePackage(await readFile(join(destination, "package.json"), "utf8")).name)}: patch\n---\n\nChanged the source.\n`;
const turboRan = "Tasks:";

test(
  "the generated hosted check delegates to the branch checks, check runs them and AGENTS names check before pushing",
  async () => {
    const destination = await bootstrapRepository();
    const workflow = await readFile(
      join(destination, ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(workflow).toContain("bun run check:branch");
    const scripts = parsePackage(
      await readFile(join(destination, "package.json"), "utf8"),
    ).scripts;
    expect(scripts.check).toBe(
      "bun run check:static && bun run --silent check:skip-branch-gates && turbo run build test --output-logs=errors-only && bun run --silent check:skip-branch-gates --notice",
    );
    expect(scripts["check:pr"]).toBe("BRANCH_GATES=required bun run check");
    expect(scripts["check:branch"]).toContain("bun run check:changesets");
    expect(scripts["check:branch"]).not.toContain("--fail-on-baseline-growth");
    expect(scripts["check:branch"]).toContain(
      'bun run check:recorded-health-sizes -- --base "${BASE:-origin/main}"',
    );
    expect(workflow).not.toContain("bun run check:changesets");
    expect(workflow).not.toContain("--fail-on-baseline-growth");
    expect(workflow).not.toContain(
      "bun scripts/check-recorded-health-sizes.ts",
    );
    const instructions = await readFile(join(destination, "AGENTS.md"), "utf8");
    expect(instructions).toContain(
      "Check command, before handing back or pushing: bun run check (it runs the branch gates; override the base with BASE=<commit>).",
    );
    expect(instructions).not.toContain("check:pr");
    expect(instructions).toContain(
      "Every pull request that changes the package needs a changeset that names the package and its version level: run bunx changeset add and choose patch, minor or major. An empty changeset passes only when every gated path the branch changes is a package.json.",
    );
    expect(instructions).not.toContain("(or --empty)");
  },
  processWatchdog(2),
);

test(
  "a bootstrapped check refuses a missing changeset before build and test, and a clean branch passes",
  async () => {
    const destination = await bootstrapRepository();
    const packagePath = join(destination, "package.json");
    const original = await readFile(packagePath, "utf8");
    const changed = original.replace(
      '"version": "0.0.0"',
      '"version": "0.0.1"',
    );
    expect(changed).not.toBe(original);
    commitIn(destination, "change package", { "package.json": changed });
    const refused = await runIn(
      destination,
      ["run", "check"],
      gitEnv,
      generatedCheckBound,
    );
    expect(refused.exitCode, output(refused)).toBe(1);
    expect(refused.stderr).toContain("no changeset");
    expect(output(refused)).not.toContain(turboRan);
    commitIn(destination, "add empty changeset", {
      ".changeset/package-change.md": "---\n---\n\n",
    });
    const passed = await runIn(
      destination,
      ["run", "check"],
      gitEnv,
      generatedCheckBound,
    );
    expect(passed.exitCode, output(passed)).toBe(0);
    expect(output(passed)).toContain(turboRan);
  },
  processWatchdog(5, 2),
);

test(
  "a bootstrapped check refuses a planted unknown name before build and test",
  async () => {
    const destination = await bootstrapRepository();
    const cliPath = join(destination, "src/cli.ts");
    commitIn(destination, "add word", {
      "src/zorb.ts": "export const zorb = 1;\n",
      "src/cli.ts": `${await readFile(cliPath, "utf8")}\nimport { zorb } from "./zorb.ts";\nvoid zorb;\n`,
      ".changeset/zorb.md": await patchChangeset(destination),
    });
    const refused = await runIn(
      destination,
      ["run", "check"],
      gitEnv,
      generatedCheckBound,
    );
    expect(refused.exitCode, output(refused)).toBe(1);
    expect(refused.stderr).toContain("zorb");
    expect(output(refused)).not.toContain(turboRan);
  },
  processWatchdog(4, 1),
);

test(
  "a bootstrapped check refuses recorded hits growth",
  async () => {
    const destination = await bootstrapRepository();
    const commandsPath = join(destination, "src/commands.ts");
    const original = await readFile(commandsPath, "utf8");
    const branches = Array.from(
      { length: 21 },
      (_, index) => `  if (value === ${index}) return ${index};`,
    ).join("\n");
    await writeFile(
      commandsPath,
      `${original}\nfunction decideBranch(value: number): number {\n${branches}\n  return 99;\n}\nvoid decideBranch(Date.now());\n`,
    );
    requireSuccess(
      await runIn(destination, ["run", "quality:fallow:record-hits"], gitEnv),
      "record grown findings",
    );
    requireSuccess(
      await runIn(destination, ["run", "format"], gitEnv),
      "format recorded findings",
    );
    commitIn(destination, "record complex function", {
      "src/commands.ts": await readFile(commandsPath, "utf8"),
      "recorded-hits/fallow-health.json": await readFile(
        join(destination, "recorded-hits/fallow-health.json"),
        "utf8",
      ),
      ".changeset/recorded-hit.md": await patchChangeset(destination),
    });
    const refused = await runIn(
      destination,
      ["run", "check"],
      gitEnv,
      generatedCheckBound,
    );
    expect(refused.exitCode, output(refused)).toBe(1);
    expect(refused.stderr).toContain("is new since origin/main");
  },
  processWatchdog(5, 1),
);

test.each([
  ["one-package", []],
  ["workspace", ["--front-door-package", "packages/demo"]],
] as const)(
  "a bootstrapped %s repository with no remote passes check with a notice naming the skipped gates, and check:pr refuses",
  async (_layout, layout) => {
    const destination = await bootstrapRepository(layout);
    git(destination, "update-ref", "-d", "refs/remotes/origin/main");
    const passed = await runIn(
      destination,
      ["run", "check"],
      gitEnv,
      generatedCheckBound,
    );
    expect(passed.exitCode, output(passed)).toBe(0);
    expect(passed.stderr).toContain(
      "Notice: incomplete: branch gates skipped (changesets, recorded health sizes, names against the base, commit labels and template-owned paths)",
    );
    const stderrLines = passed.stderr
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
    expect(stderrLines.at(-1)).toContain(
      "Notice: incomplete: branch gates skipped",
    );
    const refused = await runIn(
      destination,
      ["run", "check:pr"],
      gitEnv,
      generatedCheckBound,
    );
    expect(refused.exitCode, output(refused)).toBe(1);
    expect(refused.stderr).toContain('Base "origin/main" is missing.');
    expect(refused.stderr).not.toContain("Notice:");
  },
  processWatchdog(4, 2),
);

test(
  "a bootstrapped repository with no remote refuses a bad name added after the first commit",
  async () => {
    const destination = await bootstrapRepository();
    git(destination, "update-ref", "-d", "refs/remotes/origin/main");
    const cliPath = join(destination, "src/cli.ts");
    commitIn(destination, "feat: add bad name", {
      "src/cli.ts": `${await readFile(cliPath, "utf8")}\nexport const zorbleQuuxMeter = 1;\n`,
      ".changeset/bad-name.md": await patchChangeset(destination),
    });
    const refused = await runIn(
      destination,
      ["run", "check"],
      gitEnv,
      generatedCheckBound,
    );
    expect(refused.exitCode, output(refused)).toBe(1);
    expect(refused.stderr).toContain("zorble");
    expect(output(refused)).not.toContain("compares with HEAD only");
  },
  processWatchdog(4, 1),
);

test(
  "a bootstrapped repository on master with no remote passes check on its second and third commits, silent about the base",
  async () => {
    const destination = await bootstrapRepository();
    git(destination, "update-ref", "-d", "refs/remotes/origin/main");
    git(destination, "branch", "-m", "main", "master");
    for (const [name, subject] of [
      ["second", "chore: note the second change"],
      ["third", "chore: note the third change"],
    ] as const) {
      await writeFile(
        join(destination, `.changeset/${name}.md`),
        await patchChangeset(destination),
      );
      git(destination, "add", "--", `.changeset/${name}.md`);
      git(destination, "commit", "--quiet", "-m", subject);
    }
    const passed = await runIn(
      destination,
      ["run", "check"],
      gitEnv,
      generatedCheckBound,
    );
    expect(passed.exitCode, output(passed)).toBe(0);
    expect(passed.stderr).not.toContain("check:branch:");
    expect(passed.stderr).not.toContain("Notice: incomplete");
  },
  processWatchdog(4, 1),
);

test(
  "a bootstrapped repository on master with no remote refuses a bad name planted in its second commit",
  async () => {
    const destination = await bootstrapRepository();
    const first = git(destination, "rev-parse", "HEAD");
    git(destination, "update-ref", "-d", "refs/remotes/origin/main");
    git(destination, "branch", "-m", "main", "master");
    const cliPath = join(destination, "src/cli.ts");
    commitIn(destination, "feat: add bad name", {
      "src/cli.ts": `${await readFile(cliPath, "utf8")}\nexport const zorbleQuuxMeter = 1;\n`,
      ".changeset/bad-name.md": await patchChangeset(destination),
    });
    commitIn(destination, "chore: a third commit", {
      ".changeset/third.md": await patchChangeset(destination),
    });
    const refused = await runIn(
      destination,
      ["run", "check"],
      gitEnv,
      generatedCheckBound,
    );
    expect(refused.exitCode, output(refused)).toBe(1);
    expect(refused.stderr).toContain("zorble");
    expect(refused.stderr).toContain(
      `check:branch: a branch gate refused against the first commit ${first}, because origin/main is missing.`,
    );
  },
  processWatchdog(4, 1),
);

test(
  "a never-pushed repository refuses both changeset entries with a push-first repair and admits an explicit base",
  async () => {
    const destination = await bootstrapRepository();
    const base = git(destination, "rev-parse", "HEAD");
    git(destination, "update-ref", "-d", "refs/remotes/origin/main");
    expect(git(destination, "for-each-ref", "refs/remotes/origin")).toBe("");
    for (const args of [
      ["run", "check:changesets"],
      ["scripts/check-gated-paths.ts"],
    ]) {
      const refused = await runIn(destination, args, gitEnv);
      expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(1);
      expect(refused.stderr).toContain("Push main first");
      expect(refused.stderr).toContain("bun run check");
      expect(refused.stderr).toContain("git push -u origin main");
      expect(refused.stderr).toContain("BASE=<commit>");
      expect(refused.stderr).not.toContain("fatal:");
      requireSuccess(
        await runIn(destination, args, { ...gitEnv, BASE: base }),
        "explicit base passes",
      );
    }
  },
  processWatchdog(6),
);
