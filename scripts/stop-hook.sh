#!/bin/sh
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 1
out=$(bun src/cli.ts stop-hook --json "$@")
code=$?
if [ "$code" -eq 3 ]; then
  printf '%s' "$out" | bun -e '
    const envelope = JSON.parse(await Bun.stdin.text());
    if (typeof envelope?.message !== "string") process.exit(1);
    console.log(JSON.stringify({ decision: "block", reason: envelope.message }));
  ' && exit 0
  printf '%s\n' "$out" >&2
  exit 2
fi
if [ "$code" -eq 0 ]; then
  printf '%s' "$out" | bun -e '
    const envelope = JSON.parse(await Bun.stdin.text());
    if (typeof envelope?.message !== "string") process.exit(1);
    console.log(envelope.message);
  ' && exit 0
fi
printf '%s\n' "$out" >&2
exit "$code"
