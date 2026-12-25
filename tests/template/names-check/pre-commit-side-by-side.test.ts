import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";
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
  worktrees,
} from "../../support/git-fixture.ts";
import {
  processAlive,
  processWatchdog,
  type SignalAt,
  spawnBounded,
} from "../../support/process.ts";

const repository = join(import.meta.dir, "../../..");
const folder = ownedFolders();
const sourcePath = "src/value.ts";
const unformatted = "export const value=2;\n";
const formatted = "export const value = 2;\n";

const sharedRepairs = {
  names: "",
  "file-size": "",
  format: "",
  lint: "pre-commit: lint errors above (staged copies). Repair: correct each one in code, stage the change, and commit again. Done when bun run lint passes.\n",
  fallow:
    "pre-commit: fallow found new problems in the staged changes, compared with their merge base with origin/main (above). Repair: correct each one in code, stage the change, and commit again. Done when this hook passes on the same commit.\n",
};

const templateHook = {
  hook: ".githooks/pre-commit",
  sideBySide: ["fallow", "file-size", "lint", "names", "types"],
  repairs: {
    ...sharedRepairs,
    names:
      "pre-commit: the names check failed on the staged names (above). Repair: rename each name it lists as its line says, using git mv so the old name leaves the commit too, and commit again. Done when bun run check:names --staged passes.\n",
    types:
      "pre-commit: TypeScript rejected the staged tree (above). Repair: fix the type errors and stage the repaired files. Done when git commit passes the staged type check.\n",
  },
} as const;

const generatedHook = {
  hook: "generated-repository/settings/.githooks/pre-commit",
  sideBySide: ["fallow", "file-size", "lint", "names"],
  repairs: sharedRepairs,
} as const;

const hooks = [templateHook, generatedHook];
type Hook = (typeof hooks)[number];

const stepScript = `name=$1
await_line() {
  tries=0
  until grep -qx "$1" "$STEPS"; do
    tries=$((tries + 1))
    if [ "$tries" -gt 200 ] || grep -q "never saw" "$STEPS"; then
      echo "$name never saw: $1" >> "$STEPS"
      exit 1
    fi
    sleep 0.05
  done
}
echo "start $name" >> "$STEPS"
[ "$name" = format ] || [ "$(grep -c "^start" "$STEPS")" -le "$SIDE_BY_SIDE" ] || echo "all started" >> "$STEPS"
git show ":${sourcePath}" > "$STEPS.$name"
echo "\${GIT_OPTIONAL_LOCKS:-unset}" > "$STEPS.$name.locks"
lock=
if [ "$name" = fallow ] && [ -n "\${HOLD_LOCK_UNTIL:-}" ]; then
  lock="$(git rev-parse --git-path index).lock"
  : > "$lock"
  echo "locked" >> "$STEPS"
fi
[ "$name" = format ] || await_line "all started"
case " \${KILLED:-} " in *" $name "*) kill -KILL $$ ;; esac
case " \${REFUSED:-} " in
  *" $name "*)
    echo "$name first line"
    echo "said $name" >> "$STEPS"
    [ "$name" = format ] || for other in $REFUSED; do await_line "said $other"; done
    echo "$name last line" >&2
    exit 1
    ;;
esac
if [ -n "$lock" ]; then
  await_line "$HOLD_LOCK_UNTIL"
  rm "$lock"
fi
[ "$name" != format ] || printf "%s" "$FORMATTED" > ${sourcePath}
hangs=
case "$name \${HANG:-}" in
  "format format") hangs=1 ;;
  *" format" | "format "*) ;;
  *" checks") hangs=1 ;;
esac
if [ -n "$hangs" ]; then
  echo "pid $$" >> "$STEPS"
  if [ -z "\${NO_PS:-}" ]; then
    sleep 300 &
    echo "pid $!" >> "$STEPS"
  elif [ "$name" = fallow ]; then
    sleep 8 &
    echo "pid $!" >> "$STEPS"
  fi
  echo "hanging $name" >> "$STEPS"
  [ "$(grep -c "^hanging" "$STEPS")" -lt "$SIDE_BY_SIDE" ] || echo "all hanging" >> "$STEPS"
  if [ -n "\${NO_PS:-}" ] && [ "$name" != fallow ]; then
    await_line "no ps"
  elif [ -n "\${START_AFTER_LISTING:-}" ] && [ "$name" = lint ]; then
    await_line "listed"
    sleep 300 &
    echo "pid $!" >> "$STEPS"
    echo "started after listing" >> "$STEPS"
    wait
  else
    wait
  fi
fi
echo "end $name" >> "$STEPS"`;

const bunStub = `case "$*" in
  *check-names*|*check:names*) exec "$STEP" names ;;
  *check-file-size*|*check:file-size*) exec "$STEP" file-size ;;
  *check-fallow-gate*)
    [ -n "\${HANG:-}" ] || exec "$STEP" fallow
    exec "$REAL_BUN" --no-install "$GATE" --staged ;;
  *) exec "$REAL_BUN" "$@" ;;
esac`;

const gitStub = `if [ "$1" = write-tree ] && [ -n "\${HOLD_LOCK_UNTIL:-}" ]; then
  tries=0
  until grep -qx locked "$STEPS" || [ "$tries" -gt 200 ]; do
    tries=$((tries + 1))
    sleep 0.05
  done
fi
exec "$REAL_GIT" "$@"`;

const rmStub = `case "\${HOLD_REMOVAL:-} $*" in
  1*typecheck*)
    sleep 300 &
    echo "pid $!" >> "$STEPS"
    echo "all hanging" >> "$STEPS"
    wait ;;
esac
exec "$REAL_RM" "$@"`;

const psStub = `if [ -n "\${NO_PS:-}" ]; then
  echo "no ps" >> "$STEPS"
  exit 127
fi
listing=$("$REAL_PS" "$@")
if [ -n "\${START_AFTER_LISTING:-}" ] && ! grep -qx listed "$STEPS"; then
  echo "listed" >> "$STEPS"
  tries=0
  until grep -qx "started after listing" "$STEPS" || [ "$tries" -gt 200 ]; do
    tries=$((tries + 1))
    sleep 0.05
  done
fi
printf "%s\\n" "$listing"`;

const namesLikeTheGate = [
  "check-fallow-gate.ts",
  "generated-repository/scripts/check-fallow-gate.ts",
  "bun --no-install scripts/check-fallow-gate.ts --staged.ts",
  "1 1 check-fallow-gate.ts",
  "line\n1 1 bun check-fallow-gate.ts",
  "fallow-gate.pid.ts",
] as const;

function stagedChange(hook: Hook) {
  const outer = folder("side-by-side-");
  const root = join(outer, "repository");
  const steps = join(outer, "steps.txt");
  const temporary = join(outer, "temporary");
  const tools = join(outer, "tools");
  for (const path of [temporary, tools]) mkdirSync(path);
  initRepository(root);
  write(outer, "steps.txt", "");
  const step = writeExecutable(outer, "step", stepScript);
  writeExecutable(tools, "bun", bunStub);
  writeExecutable(tools, "git", gitStub);
  writeExecutable(tools, "ps", psStub);
  writeExecutable(tools, "rm", rmStub);
  mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
  for (const [tool, name] of [
    ["biome", "format"],
    ["eslint", "lint"],
    ["tsc", "types"],
    ["fallow", "fallow"],
  ] as const)
    writeExecutable(
      join(root, "node_modules/.bin"),
      tool,
      `cd "$ROOT" && exec "$STEP" ${name}`,
    );
  write(root, "node_modules/tiktoken/package.json", "{}\n");
  write(root, ".gitignore", "node_modules\n");
  write(root, sourcePath, "export const value = 1;\n");
  write(
    root,
    ".githooks/pre-commit",
    readFileSync(join(repository, hook.hook), "utf8"),
  );
  chmodSync(join(root, ".githooks/pre-commit"), 0o755);
  git(root, "add", "--", ".gitignore", sourcePath);
  git(root, "commit", "--no-verify", "--quiet", "-m", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(root, "config", "core.hooksPath", ".githooks");
  write(root, sourcePath, unformatted);
  git(root, "add", "--", sourcePath);
  const env = {
    ...inherited(),
    ...gitEnv,
    PATH: `${tools}${delimiter}${process.env.PATH ?? ""}`,
    TMPDIR: temporary,
    ROOT: root,
    STEP: step,
    STEPS: steps,
    SIDE_BY_SIDE: String(hook.sideBySide.length),
    FORMATTED: formatted,
    REAL_BUN: process.execPath,
    REAL_GIT: Bun.which("git") ?? "git",
    REAL_PS: Bun.which("ps") ?? "ps",
    REAL_RM: Bun.which("rm") ?? "rm",
    GATE: join(repository, "generated-repository/scripts/check-fallow-gate.ts"),
  };
  return {
    root,
    steps,
    temporary,
    env,
    lines: () => readFileSync(steps, "utf8").trim().split("\n"),
    seenBy: (name: string) => readFileSync(`${steps}.${name}`, "utf8"),
    commit: (extra: Readonly<Record<string, string>> = {}) =>
      spawnBounded(["git", "commit", "--quiet", "-m", "value"], {
        cwd: root,
        env: { ...env, ...extra },
        processGroup: true,
      }),
    commits: () => git(root, "rev-list", "--count", "HEAD"),
    stagePartly: (paths: readonly string[]) => {
      for (const path of paths) {
        write(root, path, unformatted);
        git(root, "add", "--", path);
        write(root, path, "export const value=3;\n");
      }
    },
    signalled: (
      extra: Readonly<Record<string, string>>,
      signal: SignalAt["signal"],
      processGroup = false,
    ) =>
      spawnBounded([".githooks/pre-commit"], {
        cwd: root,
        env: { ...env, HANG: "checks", ...extra },
        processGroup,
        signalAt: { ledger: steps, line: "all hanging", signal },
      }),
    leftInGitFolder: () =>
      readdirSync(join(root, ".git")).filter((name) =>
        /^(?:pre-commit-index|index\.lock)/.test(name),
      ),
  };
}

function expectNothingLeft(
  change: ReturnType<typeof stagedChange>,
  started: number,
): void {
  const pids = change
    .lines()
    .filter((line) => line.startsWith("pid "))
    .map((line) => Number(line.slice("pid ".length)));
  expect(pids, change.lines().join("\n")).toHaveLength(started);
  const left = pids.filter(processAlive);
  for (const pid of left) process.kill(pid, "SIGKILL");
  expect(left, change.lines().join("\n")).toEqual([]);
  expect(readdirSync(change.temporary)).toEqual([]);
  expect(worktrees(change.root)).toHaveLength(1);
  expect(change.leftInGitFolder()).toEqual([]);
  expect(existsSync(join(change.root, ".git/worktrees/tree"))).toBe(false);
}

const refusalOrder = [
  "names",
  "file-size",
  "format",
  "lint",
  "types",
  "fallow",
] as const;

function expectedRefusal(hook: Hook, refused: readonly string[]): string {
  const repairs = new Map<string, string>(Object.entries(hook.repairs));
  return refusalOrder
    .filter((name) => refused.includes(name))
    .map(
      (name) => `${name} first line\n${name} last line\n${repairs.get(name)}`,
    )
    .join("");
}

describe.each(hooks)("$hook runs its checks side by side", (hook) => {
  test(
    "every other check starts after formatting ends and before any of them ends",
    async () => {
      const change = stagedChange(hook);
      const done = await change.commit();
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(0);
      const lines = change.lines().filter((line) => line !== "all started");
      const count = hook.sideBySide.length;
      expect(lines.slice(0, 2)).toEqual(["start format", "end format"]);
      expect(lines.slice(2, 2 + count).toSorted()).toEqual(
        hook.sideBySide.map((name) => `start ${name}`),
      );
      expect(lines.slice(2 + count).toSorted()).toEqual(
        hook.sideBySide.map((name) => `end ${name}`),
      );
      expect(change.commits()).toBe("2");
      expect(readdirSync(change.temporary)).toEqual([]);
      expect(change.leftInGitFolder()).toEqual([]);
    },
    processWatchdog(1),
  );

  test(
    "the names and file-size checks read the staged text from before formatting, and the commit holds the formatted text",
    async () => {
      const change = stagedChange(hook);
      const done = await change.commit();
      expect(done.exit, done.stderr).toBe(0);
      expect(
        Object.fromEntries(
          hook.sideBySide.map((name) => [name, change.seenBy(name)]),
        ),
      ).toEqual(
        Object.fromEntries(
          hook.sideBySide.map((name) => [
            name,
            name === "names" || name === "file-size" ? unformatted : formatted,
          ]),
        ),
      );
      expect(git(change.root, "show", `HEAD:${sourcePath}`)).toBe(
        formatted.trim(),
      );
    },
    processWatchdog(1),
  );

  test(
    "all failing checks print whole and in order, whatever order they speak in",
    async () => {
      const change = stagedChange(hook);
      const refused = refusalOrder.filter(
        (name) => name === "format" || hook.sideBySide.some((s) => s === name),
      );
      const done = await change.commit({ REFUSED: refused.join(" ") });
      expect(done).toEqual({
        exit: 1,
        stdout: "",
        stderr: expectedRefusal(hook, refused),
      });
      expect(change.commits()).toBe("1");
    },
    processWatchdog(1),
  );

  test(
    "any one check that refuses, or that a signal kills, fails the commit",
    async () => {
      for (const name of ["format", ...hook.sideBySide]) {
        const refusing = stagedChange(hook);
        expect(await refusing.commit({ REFUSED: name })).toEqual({
          exit: 1,
          stdout: "",
          stderr: expectedRefusal(hook, [name]),
        });
        const killed = stagedChange(hook);
        const done = await killed.commit({ KILLED: name });
        expect(done.exit, `${name} killed: ${done.stderr}`).toBe(1);
        expect(done.stderr, `${name} killed`).toContain("Repair: ");
        expect(killed.commits()).toBe("1");
      }
    },
    processWatchdog(2 * (hook.sideBySide.length + 1)),
  );

  test(
    "a lint tool that cannot start fails the commit",
    async () => {
      const change = stagedChange(hook);
      const eslint = join(change.root, "node_modules/.bin/eslint");
      write(change.root, "node_modules/.bin/eslint", "#!/missing/shell\n");
      chmodSync(eslint, 0o755);
      const done = await change.commit({ SIDE_BY_SIDE: "1" });
      expect(done.exit).toBe(1);
      expect(done.stderr).toContain(hook.repairs.lint);
    },
    processWatchdog(1),
  );

  test(
    "no check needs the index lock while the Fallow gate holds it",
    async () => {
      const change = stagedChange(hook);
      const last = hook === templateHook ? "types" : "lint";
      const done = await spawnBounded([".githooks/pre-commit"], {
        cwd: change.root,
        env: { ...change.env, HOLD_LOCK_UNTIL: `end ${last}` },
        processGroup: true,
      });
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(0);
      expect(change.lines()).toContain("locked");
      for (const name of hook.sideBySide)
        expect(change.seenBy(`${name}.locks`), name).toBe("0\n");
    },
    processWatchdog(1),
  );

  const signals = [
    ["SIGTERM", 143, "the hook alone", false],
    ["SIGHUP", 129, "the hook alone", false],
    ["SIGINT", 130, "the hook alone", false],
    ["SIGINT", 130, "its whole process group, as Ctrl-C does", true],
  ] as const satisfies readonly (readonly [
    SignalAt["signal"],
    number,
    string,
    boolean,
  ])[];
  test.each(signals)(
    "%s exits %d and leaves no process, temp folder, worktree or index copy when it reaches %s",
    async (signal, exit, _target, processGroup) => {
      const change = stagedChange(hook);
      const done = await change.signalled({}, signal, processGroup);
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(
        exit,
      );
      expectNothingLeft(change, 2 * hook.sideBySide.length);
    },
    processWatchdog(1),
  );

  test.each([
    ["the lint loop", "checks", hook.sideBySide.length],
    ["the format loop", "format", 1],
  ] as const)(
    "a stopped hook leaves nothing of %s behind, whatever its partially staged files are called",
    async (_loop, hang, hanging) => {
      const change = stagedChange(hook);
      change.stagePartly([sourcePath, ...namesLikeTheGate]);
      const done = await change.signalled(
        { HANG: hang, SIDE_BY_SIDE: String(hanging) },
        "SIGTERM",
      );
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      expectNothingLeft(change, 2 * hanging);
    },
    processWatchdog(1),
  );

  test(
    "a stopped hook also stops a process that a check starts while the hook lists them",
    async () => {
      const change = stagedChange(hook);
      const done = await change.signalled(
        { START_AFTER_LISTING: "1" },
        "SIGTERM",
      );
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      expect(change.lines()).toContain("started after listing");
      expectNothingLeft(change, 2 * hook.sideBySide.length + 1);
    },
    processWatchdog(1),
  );

  test(
    "without ps, a stopped hook stops the Fallow gate, waits for the tools already running and leaves nothing behind",
    async () => {
      const change = stagedChange(hook);
      const done = await change.signalled({ NO_PS: "1" }, "SIGTERM");
      expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
      expect(
        change
          .lines()
          .filter((line) => line.startsWith("end ") && line !== "end format")
          .toSorted(),
      ).toEqual(
        hook.sideBySide
          .filter((name) => name !== "fallow")
          .map((name) => `end ${name}`),
      );
      expectNothingLeft(change, hook.sideBySide.length + 1);
    },
    processWatchdog(1),
  );
});

test(
  "a template hook stopped while the type check removes its staged tree leaves no temp folder",
  async () => {
    const change = stagedChange(templateHook);
    const done = await change.signalled(
      { HANG: "", HOLD_REMOVAL: "1" },
      "SIGTERM",
    );
    expect(done.exit, `${done.stderr}${change.lines().join("\n")}`).toBe(143);
    expectNothingLeft(change, 1);
  },
  processWatchdog(1),
);
