import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { write, writeExecutable } from "./fixture-files.ts";
import { git, gitEnv, inherited, initRepository } from "./git-fixture.ts";
import { type SignalAt, spawnBounded } from "./process.ts";

const repository = join(import.meta.dir, "../..");
export const sourcePath = "src/value.ts";
export const unformatted = "export const value=2;\n";
export const formatted = "export const value = 2;\n";

const sharedRepairs = {
  names: "",
  "file-size": "",
  format: "",
  lint: "pre-commit: lint errors above (staged copies). Repair: correct each one in code, stage the change, and commit again. Done when bun run lint passes.\n",
  fallow:
    "pre-commit: fallow found new problems in the staged changes, compared with their merge base with origin/main (above). Repair: correct each one in code, stage the change, and commit again. Done when this hook passes on the same commit.\n",
};

export const templateHook = {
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

export const hooks = [templateHook, generatedHook];
export type Hook = (typeof hooks)[number];

const awaitLine = `await_line() {
  tries=0
  until grep -qx "$1" "$STEPS"; do
    tries=$((tries + 1))
    if [ "$tries" -gt 200 ] || grep -q "never saw" "$STEPS"; then
      echo "$name never saw: $1" >> "$STEPS"
      exit 1
    fi
    sleep 0.05
  done
}`;

const stepScript = `name=$1
${awaitLine}
echo "start $name" >> "$STEPS"
[ "$name" = format ] || [ "$(grep -c "^start" "$STEPS")" -le "$SIDE_BY_SIDE" ] || echo "all started" >> "$STEPS"
git show ":${sourcePath}" > "$STEPS.$name"
echo "\${GIT_OPTIONAL_LOCKS:-unset}" > "$STEPS.$name.locks"
lock=
if [ "$name" = fallow ] && [ -n "\${HOLD_LOCK_UNTIL:-}" ]; then
  lock="$ROOT/.git/index.lock"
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
[ "$name" != format ] || [ -z "\${TOUCH_AFTER_FORMAT:-}" ] || touch -t 202006010000 "$TOUCH_AFTER_FORMAT"
hangs=
case "$name \${HANG:-}" in
  "format format") hangs=1 ;;
  "lint lint") hangs=1 ;;
  *" format" | "format "*) ;;
  *" lint") ;;
  *" checks") hangs=1 ;;
esac
if [ -n "\${PLANT_TOOL_PID:-}" ] && [ "$name" = names ]; then
  for entry in "$TMPDIR"/*; do
    [ -d "$entry" ] && printf "%s\\n" "$PLANT_TOOL_PID" >> "$entry/tool.pids"
  done
fi
if [ "\${HANG:-}" = lint ] && [ "$name" != lint ]; then
  if [ "$name" = fallow ]; then
    echo "settled fallow $$" >> "$STEPS"
  else
    echo "settled $name $PPID" >> "$STEPS"
  fi
fi
if [ -n "\${DROP_SCRATCH_DURING_LINT:-}" ] && [ "$name" = lint ]; then
  await_line "end fallow"
  await_line "reported format"
  for entry in "$TMPDIR"/*; do
    [ -d "$entry" ] && "$REAL_RM" -rf -- "$entry"
  done
fi
if [ -n "$hangs" ]; then
  if [ "\${HANG:-}" = lint ]; then
    for done_name in names file-size fallow; do
      await_line "end $done_name"
    done
    for pid in $(awk '/^settled (names|file-size|fallow) / { print $3 }' "$STEPS"); do
      tries=0
      while kill -0 "$pid" 2>/dev/null; do
        tries=$((tries + 1))
        if [ "$tries" -gt 200 ]; then
          echo "$name never saw settled pid $pid end" >> "$STEPS"
          exit 1
        fi
        sleep 0.05
      done
    done
    await_line "reported format"
    tries=0
    while ls "$TMPDIR"/*/fallow-gate.pid >/dev/null 2>&1 && [ "$tries" -le 200 ]; do
      tries=$((tries + 1))
      sleep 0.05
    done
    echo "running lint $PPID" >> "$STEPS"
  fi
  echo "pid $$" >> "$STEPS"
  if [ -z "\${NO_PS:-}" ]; then
    sleep 300 &
    echo "pid $!" >> "$STEPS"
  elif [ "$name" = fallow ]; then
    sleep 8 &
    echo "pid $!" >> "$STEPS"
  fi
  [ -z "\${ORPHAN:-}" ] || [ "$name" != "$ORPHAN" ] || kill -TERM "$PPID"
  [ "$name" != names ] || echo "$$ \${!:-}" > "$STEPS.names-pids"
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
    [ -n "\${HANG:-}" ] && [ "\${HANG:-}" != lint ] || exec "$STEP" fallow
    exec "$REAL_BUN" --no-install "$GATE" --staged ;;
  *) exec "$REAL_BUN" "$@" ;;
esac`;

const gitStub = `name=git
${awaitLine}
case "$1 \${SLOW_GATE_TREE:-} \${GIT_INDEX_FILE:-}" in
  "write-tree 1 "*pre-commit-index*)
    echo "all hanging" >> "$STEPS"
    sleep 1
    status=0
    "$REAL_GIT" "$@" || status=$?
    echo "gate tree ended" >> "$STEPS"
    exit "$status" ;;
esac
if [ "$1" = write-tree ] && [ -n "\${HOLD_LOCK_UNTIL:-}" ]; then
  tries=0
  until grep -qx locked "$STEPS" || [ "$tries" -gt 200 ]; do
    tries=$((tries + 1))
    sleep 0.05
  done
fi
if [ -n "\${DROP_SCRATCH_BEFORE_TYPES:-}" ]; then
  case "$*" in
    "diff --cached --no-renames --quiet -- *.ts *.mts *.cts *.mjs :(glob)**/tsconfig*.json")
      for entry in "$TMPDIR"/*; do
        while [ -d "$entry" ]; do "$REAL_RM" -rf -- "$entry"; done
      done
      echo "dropped scratch" >> "$STEPS"
      await_line "lint copied" ;;
  esac
fi
if [ -n "\${FAIL_ABSOLUTE_GIT_DIR:-}" ] && [ "$1" = rev-parse ] && [ "$2" = --absolute-git-dir ]; then
  exit 1
fi
exec "$REAL_GIT" "$@"`;

const mkdirStub = `name=mkdir
${awaitLine}
case "\${DROP_SCRATCH_BEFORE_TYPES:-} $*" in
  "1 -p "*/pre-commit.??????) await_line "dropped scratch" ;;
esac
exec "$REAL_MKDIR" "$@"`;

const cpStub = `name=cp
${awaitLine}
case "\${DROP_SCRATCH_BEFORE_TYPES:-} $*" in
  "1 "*/lint-index)
    await_line "dropped scratch"
    status=0
    "$REAL_CP" "$@" || status=$?
    echo "lint copied" >> "$STEPS"
    exit "$status" ;;
esac
exec "$REAL_CP" "$@"`;

const rmStub = `case "\${HOLD_REMOVAL:-} $*" in
  1*typecheck*)
    sleep 300 &
    echo "pid $!" >> "$STEPS"
    echo "all hanging" >> "$STEPS"
    wait ;;
esac
flags=1
for arg do
  if [ "$flags" -eq 1 ]; then
    case "$arg" in
      --) flags=0; continue ;;
      -*) continue ;;
      *) flags=0 ;;
    esac
  fi
  printf "%s\\n" "$arg" >> "$STEPS.rm"
  case "$arg" in
    /*) target=$arg ;;
    *) target="$PWD/$arg" ;;
  esac
  case "/$target/" in
    */../*)
      echo "rm stub refused path outside fixture: $arg" >&2
      exit 99 ;;
  esac
  case "$target" in
    "$OUTER"/*|"$REAL_OUTER"/*) ;;
    *)
      echo "rm stub refused path outside fixture: $arg" >&2
      exit 99 ;;
  esac
done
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
if [ -n "\${END_PARENT_AFTER_LISTING:-}" ] && ! grep -qx "parent ended" "$STEPS"; then
  read -r parent child < "$STEPS.names-pids"
  kill -KILL "$parent"
  tries=0
  until [ "$("$REAL_PS" -o ppid= -p "$child" | tr -d " ")" != "$parent" ] || [ "$tries" -gt 200 ]; do
    tries=$((tries + 1))
    sleep 0.05
  done
  echo "parent ended" >> "$STEPS"
fi
printf "%s\\n" "$listing"`;

const sortStub = `output=$("$REAL_SORT" "$@")
if [ -n "\${RECORD_STOP_LIST:-}" ]; then
  printf "%s\\n" "$output" >> "$STEPS.stopped"
fi
printf "%s\\n" "$output"`;

const catStub = `status=0
"$REAL_CAT" "$@" || status=$?
case "\${HANG:-}\${DROP_SCRATCH_DURING_LINT:-} $*" in
  " "*) ;;
  *format.log) echo "reported format" >> "$STEPS" ;;
esac
exit "$status"`;

export function preCommitFixture(
  folder: (prefix: string) => string,
  hook: Hook,
) {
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
  writeExecutable(tools, "mkdir", mkdirStub);
  writeExecutable(tools, "cp", cpStub);
  writeExecutable(tools, "sort", sortStub);
  writeExecutable(tools, "cat", catStub);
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
      `cd "$ROOT" && echo "$*" > "$STEPS.${name}.args" && exec "$STEP" ${name}`,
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
    OUTER: outer,
    REAL_OUTER: realpathSync(outer),
    ROOT: root,
    STEP: step,
    STEPS: steps,
    SIDE_BY_SIDE: String(hook.sideBySide.length),
    FORMATTED: formatted,
    REAL_BUN: process.execPath,
    REAL_GIT: Bun.which("git") ?? "git",
    REAL_PS: Bun.which("ps") ?? "ps",
    REAL_RM: Bun.which("rm") ?? "rm",
    REAL_MKDIR: Bun.which("mkdir") ?? "mkdir",
    REAL_CP: Bun.which("cp") ?? "cp",
    REAL_CAT: Bun.which("cat") ?? "cat",
    REAL_SORT: Bun.which("sort") ?? "sort",
    GATE: join(repository, "generated-repository/scripts/check-fallow-gate.ts"),
  };
  return {
    root,
    realRoot: realpathSync(root),
    steps,
    temporary,
    realTemporary: realpathSync(temporary),
    env,
    lines: () => readFileSync(steps, "utf8").trim().split("\n"),
    removedPaths: () =>
      existsSync(`${steps}.rm`)
        ? readFileSync(`${steps}.rm`, "utf8").trim().split("\n").filter(Boolean)
        : [],
    stoppedPids: () =>
      existsSync(`${steps}.stopped`)
        ? readFileSync(`${steps}.stopped`, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean)
            .map(Number)
        : [],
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
