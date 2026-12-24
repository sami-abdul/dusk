#!/bin/sh
# Finds Node.js and runs one of the scripts here with it, from any shell and any folder.
#   lib/run.sh <script in this folder's parent> [arguments]
#   lib/run.sh --which      only names the Node.js it finds
script=$1
shift
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
app=$(sed -n "s/^  name: '\(.*\)',\$/\1/p" "$root/packages/shared/src/brand.ts" | head -n 1)
least=$(sed -n 's/.*"node": *">=\([0-9]*\).*/\1/p' "$root/package.json" | head -n 1)

if ! command -v node >/dev/null 2>&1; then
  echo "$app needs Node.js $least or newer, and there is none on this computer. Get it from https://nodejs.org, then run this again." >&2
  exit 1
fi

# Says why a Node.js that is there does not start: in its own words, and with the command that helps where there is one.
explain() {
  said=$(exec 2>&1; node -v | head -n 20)
  echo "The Node.js at $(command -v node) does not start. It says:"
  # A shell that could not start it puts the name and the line of this file first.
  printf '%s\n' "${said:-nothing}" | sed -n '/[^[:space:]]/{s/^.*run\.sh: [line 0-9]*: //;s/^/  /;p;q;}'
  help=
  case $said in
    *libatomic.so.1*)
      # Node.js needs it since version 25, and Ubuntu Server comes without it.
      if command -v apt >/dev/null 2>&1; then help='sudo apt install libatomic1'
      elif command -v dnf >/dev/null 2>&1; then help='sudo dnf install libatomic'
      elif command -v zypper >/dev/null 2>&1; then help='sudo zypper install libatomic1'
      fi ;;
    *'Library not loaded'*)
      # Homebrew replaced a library that its Node.js was built with.
      help=$(printf '%s\n' "$said" | sed -n 's|.*Referenced from:.*/Cellar/\([^/]*\)/.*|brew reinstall \1|p' | head -n 1) ;;
    *GLIBC* | *'newer than running OS'*)
      echo 'It is made for a newer system than this one. Update the system, then run this again.'
      return ;;
  esac
  if [ -n "$help" ]; then
    echo 'Run this first, then your command again:'
    echo "  $help"
  else
    echo 'Put that right, or get one made for this computer from https://nodejs.org. When node --version prints a number, run this again.'
  fi
}

# The number alone, whatever a wrapper around Node.js says before it.
version=$(exec 2>/dev/null; node -v | sed -n 's/^v\([0-9][0-9.]*\).*/\1/p')
if [ -z "$version" ]; then
  explain >&2
  exit 1
fi
if [ "${version%%.*}" -lt "$least" ]; then
  echo "$app needs Node.js $least or newer, and this is Node.js $version. Get the new one from https://nodejs.org, then run this again." >&2
  exit 1
fi
if [ "$script" = --which ]; then
  command -v node
  exit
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
