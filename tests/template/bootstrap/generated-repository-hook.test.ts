import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  ownedFolders,
  write,
  writeExecutable,
} from "../../support/fixture-files.ts";
import {
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog, spawnBounded } from "../../support/process.ts";

const hookSource = join(
  import.meta.dir,
  "../../../generated-repository/settings/.githooks/pre-commit",
);
const repositoryHook = ".githooks/repository-pre-commit";
const commitMilliseconds = 20_000;
const folder = ownedFolders();

type HookFixture = { readonly root: string; readonly steps: string };
type TemplateCheck = "names" | "file-size";

function repositoryWithStubChecks(): HookFixture {
  const outer = folder("repository-hook-");
  const root = join(outer, "repository");
  const steps = join(outer, "steps.txt");
  initRepository(root);
  write(root, ".githooks/pre-commit", readFileSync(hookSource, "utf8"));
  chmodSync(join(root, ".githooks/pre-commit"), 0o755);
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  for (const tool of ["biome", "eslint", "fallow"])
    writeExecutable(join(root, "node_modules/.bin"), tool, "exit 0");
  write(root, ".gitignore", "node_modules/\n");
  write(
    root,
    "check-step.sh",
    'printf "%s\\n" "$1" >> "$STEPS"\nif [ "$1" = "${FAIL_STEP:-}" ]; then echo "$1 refused" >&2; exit 1; fi\n',
  );
  write(
    root,
    "package.json",
    `${JSON.stringify({
      scripts: {
        "check:names": "sh check-step.sh names",
        "check:file-size": "sh check-step.sh file-size",
      },
    })}\n`,
  );
  mkdirSync(join(root, "docs"));
  git(
    root,
    "add",
    "--",
    ".githooks/pre-commit",
    ".gitignore",
    "check-step.sh",
    "package.json",
  );
  git(root, "commit", "--no-verify", "--quiet", "-m", "base");
  git(root, "config", "core.hooksPath", ".githooks");
  return { root, steps };
}

function writeRepositoryHook(fixture: HookFixture, exitCode: number): void {
  writeExecutable(
    fixture.root,
    repositoryHook,
    `printf "repository hook in %s\\n" "$(pwd -P)" >> "$STEPS"\nexit ${exitCode}`,
  );
}

function withoutBunRunLines(stderr: string): string {
  return stderr
    .split("\n")
    .filter(
      (line) => !line.startsWith("$ ") && !line.startsWith("error: script "),
    )
    .join("\n");
}

function inNameOrder(steps: string): string {
  return steps.replace("names\nfile-size\n", "file-size\nnames\n");
}

async function commitNotes(
  fixture: HookFixture,
  options: {
    readonly refusingCheck?: TemplateCheck;
    readonly startFolder?: string;
  } = {},
) {
  write(fixture.root, "docs/notes.md", "notes\n");
  git(fixture.root, "add", "--", "docs/notes.md");
  const commit = await spawnBounded(
    ["git", "commit", "--quiet", "-m", "notes"],
    {
      cwd: join(fixture.root, options.startFolder ?? ""),
      env: {
        ...inherited(),
        ...gitEnv,
        STEPS: fixture.steps,
        FAIL_STEP: options.refusingCheck ?? "",
      },
      boundMilliseconds: commitMilliseconds,
      processGroup: true,
    },
  );
  return {
    exit: commit.exit,
    stderr: withoutBunRunLines(commit.stderr),
    steps: existsSync(fixture.steps)
      ? inNameOrder(readFileSync(fixture.steps, "utf8"))
      : "",
    committed: git(fixture.root, "rev-list", "--count", "HEAD") === "2",
  };
}

describe("a generated repository's pre-commit hook runs the repository hook", () => {
  test(
    "with no repository hook, the template checks run and the commit passes",
    async () => {
      const fixture = repositoryWithStubChecks();
      expect(await commitNotes(fixture)).toEqual({
        exit: 0,
        stderr: "",
        steps: "file-size\nnames\n",
        committed: true,
      });
    },
    processWatchdog(4),
  );

  test(
    "a repository hook that exits 0 runs first, and the template checks run after it",
    async () => {
      const fixture = repositoryWithStubChecks();
      writeRepositoryHook(fixture, 0);
      expect(await commitNotes(fixture)).toEqual({
        exit: 0,
        stderr: "",
        steps: `repository hook in ${fixture.root}\nfile-size\nnames\n`,
        committed: true,
      });
    },
    processWatchdog(4),
  );

  test(
    "the repository hook runs from the repository root when git commit starts in a subfolder",
    async () => {
      const fixture = repositoryWithStubChecks();
      writeRepositoryHook(fixture, 0);
      expect(
        (await commitNotes(fixture, { startFolder: "docs" })).steps,
      ).toStartWith(`repository hook in ${fixture.root}\n`);
    },
    processWatchdog(4),
  );

  test(
    "a template check still refuses the commit after the repository hook exits 0",
    async () => {
      const fixture = repositoryWithStubChecks();
      writeRepositoryHook(fixture, 0);
      expect(await commitNotes(fixture, { refusingCheck: "names" })).toEqual({
        exit: 1,
        stderr: "names refused\n",
        steps: `repository hook in ${fixture.root}\nfile-size\nnames\n`,
        committed: false,
      });
    },
    processWatchdog(4),
  );

  test(
    "a repository hook that exits non-zero stops the commit, naming the hook and its exit code, before any template check runs",
    async () => {
      const fixture = repositoryWithStubChecks();
      writeRepositoryHook(fixture, 3);
      expect(await commitNotes(fixture)).toEqual({
        exit: 1,
        stderr: `pre-commit: ${repositoryHook} exited 3, so the commit stops (its output is above). Repair: fix what it reports, then commit again.\n`,
        steps: `repository hook in ${fixture.root}\n`,
        committed: false,
      });
    },
    processWatchdog(4),
  );
});

describe("a generated repository's pre-commit hook refuses a repository hook it cannot run", () => {
  const notRegular = `pre-commit: ${repositoryHook} is not a regular file. Repair: replace it with an executable regular file, or remove it, then commit again.\n`;
  test.each([
    [
      "is not executable",
      (fixture: HookFixture) => {
        writeRepositoryHook(fixture, 0);
        chmodSync(join(fixture.root, repositoryHook), 0o644);
      },
      `pre-commit: ${repositoryHook} is not executable. Repair: run chmod +x ${repositoryHook} and git add --chmod=+x ${repositoryHook}, or remove it, then commit again.\n`,
    ],
    [
      "is a folder",
      (fixture: HookFixture) => {
        mkdirSync(join(fixture.root, repositoryHook));
      },
      notRegular,
    ],
    [
      "is a symbolic link to an executable file",
      (fixture: HookFixture) => {
        writeExecutable(fixture.root, ".githooks/linked-target", "exit 0");
        symlinkSync("linked-target", join(fixture.root, repositoryHook));
      },
      notRegular,
    ],
  ] as const)(
    "a repository hook that %s stops the commit with its cause and Repair, and runs nothing",
    async (_label, place, refusal) => {
      const fixture = repositoryWithStubChecks();
      place(fixture);
      expect(await commitNotes(fixture)).toEqual({
        exit: 1,
        stderr: refusal,
        steps: "",
        committed: false,
      });
    },
    processWatchdog(3),
  );
});
