#!/bin/sh
cd "${CLAUDE_PROJECT_DIR:-.}" || exit 1
bun src/cli.ts stop-hook "$@"
code=$?
if [ "$code" -eq 3 ]; then exit 2; fi
exit "$code"
