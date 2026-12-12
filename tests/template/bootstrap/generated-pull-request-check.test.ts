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

test(
  "the generated hosted check delegates to the branch checks and AGENTS names the pre-push script",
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
    expect(scripts["check:pr"]).toBe("bun run check && bun run check:branch");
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
      "PR check, before handing back or pushing: bun run check:pr",
    );
    expect(instructions).toContain("bunx changeset add");
    expect(instructions).toContain("--empty");
  },
  processWatchdog(2),
);

test(
  "a bootstrapped pre-push check refuses a missing changeset while check passes",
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
    requireSuccess(
      await runIn(destination, ["run", "check"], gitEnv, generatedCheckBound),
      "check alone passes",
    );
    const refused = await runIn(
      destination,
      ["run", "check:pr"],
      gitEnv,
      generatedCheckBound,
    );
    expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(1);
    expect(refused.stderr).toContain("no changeset");
    commitIn(destination, "add empty changeset", {
      ".changeset/package-change.md": "---\n---\n\n",
    });
    requireSuccess(
      await runIn(
        destination,
        ["run", "check:pr"],
        gitEnv,
        generatedCheckBound,
      ),
      "pre-push passes with changeset",
    );
  },
  processWatchdog(5, 3),
);

test(
  "a bootstrapped pre-push check refuses recorded hits growth while check passes",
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
      ".changeset/recorded-hit.md": "---\n---\n",
    });
    requireSuccess(
      await runIn(destination, ["run", "check"], gitEnv, generatedCheckBound),
      "check alone admits recorded findings",
    );
    const refused = await runIn(
      destination,
      ["run", "check:pr"],
      gitEnv,
      generatedCheckBound,
    );
    expect(refused.exitCode, `${refused.stderr}${refused.stdout}`).toBe(1);
    expect(refused.stderr).toContain("is new since origin/main");
  },
  processWatchdog(6, 2),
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
