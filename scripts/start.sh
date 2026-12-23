#!/bin/sh
# Runs the app in this terminal until you press Ctrl+C. `pnpm start` does the same.
exec sh "$(dirname -- "$0")/lib/run.sh" start.mjs "$@"
