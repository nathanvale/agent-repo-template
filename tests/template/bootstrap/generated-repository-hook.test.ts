import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { ownedFolders, write } from "../../support/fixture-files.ts";
import {
  git,
  gitEnv,
  inherited,
  initRepository,
} from "../../support/git-fixture.ts";
import { processWatchdog } from "../../support/process.ts";

const hookText = readFileSync(
  join(
    import.meta.dir,
    "../../../generated-repository/settings/.githooks/pre-commit",
  ),
  "utf8",
);
const repositoryHook = ".githooks/repository-pre-commit";
const commitMilliseconds = 20_000;
const folder = ownedFolders();

type Tree = { readonly root: string; readonly steps: string };

function treeWithStubChecks(): Tree {
  const outer = folder("repository-hook-");
  const root = join(outer, "tree");
  const steps = join(outer, "steps.txt");
  initRepository(root);
  write(root, ".githooks/pre-commit", hookText);
  chmodSync(join(root, ".githooks/pre-commit"), 0o755);
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  for (const tool of ["biome", "eslint", "fallow"]) {
    write(root, `node_modules/.bin/${tool}`, "#!/bin/sh\nexit 0\n");
    chmodSync(join(root, "node_modules/.bin", tool), 0o755);
  }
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

function writeRepositoryHook(tree: Tree, exitCode: number): void {
  write(
    tree.root,
    repositoryHook,
    `#!/bin/sh\nprintf "repository hook in %s\\n" "$(pwd -P)" >> "$STEPS"\nexit ${exitCode}\n`,
  );
  chmodSync(join(tree.root, repositoryHook), 0o755);
}

function withoutBunRunLines(stderr: string): string {
  return stderr
    .split("\n")
    .filter(
      (line) => !line.startsWith("$ ") && !line.startsWith("error: script "),
    )
    .join("\n");
}

function commitNotes(
  tree: Tree,
  options: { readonly failStep?: string; readonly folder?: string } = {},
) {
  write(tree.root, "docs/notes.md", "notes\n");
  git(tree.root, "add", "--", "docs/notes.md");
  const commit = Bun.spawnSync(["git", "commit", "--quiet", "-m", "notes"], {
    cwd: join(tree.root, options.folder ?? ""),
    env: {
      ...inherited(),
      ...gitEnv,
      STEPS: tree.steps,
      FAIL_STEP: options.failStep ?? "",
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: commitMilliseconds,
    killSignal: "SIGKILL",
  });
  if (commit.exitedDueToTimeout)
    throw new Error(
      `git commit did not exit within ${commitMilliseconds} ms, so the hook outcome is unknown.`,
    );
  return {
    exit: commit.exitCode,
    stderr: withoutBunRunLines(commit.stderr.toString()),
    steps: existsSync(tree.steps) ? readFileSync(tree.steps, "utf8") : "",
    committed: git(tree.root, "rev-list", "--count", "HEAD") === "2",
  };
}

describe("a generated repository's pre-commit hook runs the repository hook", () => {
  test(
    "with no repository hook, the template checks run and the commit passes",
    () => {
      const tree = treeWithStubChecks();
      expect(commitNotes(tree)).toEqual({
        exit: 0,
        stderr: "",
        steps: "names\nfile-size\n",
        committed: true,
      });
    },
    processWatchdog(4),
  );

  test(
    "a repository hook that exits 0 runs first, from the repository root when git commit starts in a subfolder, and the template checks run after it",
    () => {
      const tree = treeWithStubChecks();
      writeRepositoryHook(tree, 0);
      expect(commitNotes(tree, { folder: "docs" })).toEqual({
        exit: 0,
        stderr: "",
        steps: `repository hook in ${tree.root}\nnames\nfile-size\n`,
        committed: true,
      });
    },
    processWatchdog(4),
  );

  test(
    "a template check still refuses the commit after the repository hook exits 0",
    () => {
      const tree = treeWithStubChecks();
      writeRepositoryHook(tree, 0);
      expect(commitNotes(tree, { failStep: "names" })).toEqual({
        exit: 1,
        stderr: "names refused\n",
        steps: `repository hook in ${tree.root}\nnames\n`,
        committed: false,
      });
    },
    processWatchdog(4),
  );

  test(
    "a repository hook that exits non-zero stops the commit, naming the hook and its exit code, before any template check runs",
    () => {
      const tree = treeWithStubChecks();
      writeRepositoryHook(tree, 3);
      expect(commitNotes(tree)).toEqual({
        exit: 1,
        stderr: `pre-commit: ${repositoryHook} exited 3, so the commit stops (its output is above). Repair: fix what it reports, then commit again.\n`,
        steps: `repository hook in ${tree.root}\n`,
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
      (tree: Tree) => {
        writeRepositoryHook(tree, 0);
        chmodSync(join(tree.root, repositoryHook), 0o644);
      },
      `pre-commit: ${repositoryHook} is not executable. Repair: run chmod +x ${repositoryHook} and git add --chmod=+x ${repositoryHook}, or remove it, then commit again.\n`,
    ],
    [
      "is a folder",
      (tree: Tree) => {
        mkdirSync(join(tree.root, repositoryHook));
      },
      notRegular,
    ],
    [
      "is a symbolic link to an executable file",
      (tree: Tree) => {
        writeRepositoryHook(tree, 0);
        const target = join(tree.root, ".githooks/linked-target");
        write(
          tree.root,
          ".githooks/linked-target",
          readFileSync(join(tree.root, repositoryHook), "utf8"),
        );
        chmodSync(target, 0o755);
        unlinkSync(join(tree.root, repositoryHook));
        symlinkSync("linked-target", join(tree.root, repositoryHook));
      },
      notRegular,
    ],
  ] as const)(
    "a repository hook that %s stops the commit with its cause and Repair, and runs nothing",
    (_label, place, refusal) => {
      const tree = treeWithStubChecks();
      place(tree);
      expect(commitNotes(tree)).toEqual({
        exit: 1,
        stderr: refusal,
        steps: "",
        committed: false,
      });
    },
    processWatchdog(3),
  );
});
