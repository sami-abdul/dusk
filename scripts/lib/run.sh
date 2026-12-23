#!/bin/sh
# Finds Node.js and runs one of the scripts here with it, from any shell and any folder.
#   lib/run.sh <script in this folder's parent> [arguments]
script=$1
shift
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
app=$(sed -n "s/^  name: '\(.*\)',\$/\1/p" "$root/packages/shared/src/brand.ts" | head -n 1)
least=$(sed -n 's/.*"node": *">=\([0-9]*\).*/\1/p' "$root/package.json" | head -n 1)

if ! command -v node >/dev/null 2>&1; then
  echo "$app needs Node.js $least or newer, and there is none on this computer. Get it from https://nodejs.org, then run this again." >&2
  exit 1
fi
version=$(node -v)
version=${version#v}
if [ "${version%%.*}" -lt "$least" ]; then
  echo "$app needs Node.js $least or newer, and this is Node.js $version. Get the new one from https://nodejs.org, then run this again." >&2
  exit 1
fi

# An update that was cut off while it replaced the files here is finished with the files of the
# version that runs, which are complete.
code=$root
if [ -e "$root/.versions/replacing-files" ] && [ -e "$root/.versions/current/scripts/$script" ]; then
  code=$root/.versions/current
fi
# For what the commands fetch. The server talks to T3 on this computer, which no proxy can reach.
[ "$script" = start.mjs ] || export NODE_USE_ENV_PROXY=1
# Older versions of Node.js 24 call their SQLite experimental, in the middle of what a command says.
exec node --disable-warning=ExperimentalWarning "$code/scripts/$script" "$@"
