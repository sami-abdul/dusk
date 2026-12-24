#!/bin/sh
# Finds Node.js and runs one of the scripts here with it, from any shell and any folder.
#   lib/run.sh <script in this folder's parent> [arguments]
#   lib/run.sh --which <command>   only names the Node.js it finds, for that command
script=$1
shift
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P) || exit 1
app=$(sed -n "s/^  name: '\(.*\)',\$/\1/p" "$root/packages/shared/src/brand.ts" | head -n 1)
least=$(sed -n 's/.*"node": *">=\([0-9]*\).*/\1/p' "$root/package.json" | head -n 1)

# A path or an option as a person can type it, with ~ for the home folder. Without a HOME nothing is in it.
home=${HOME:-/}
typed() {
  case ${1#"$home"/} in
    '' | *[!A-Za-z0-9_./:=-]*)
      case $1 in
        # In double quotes a terminal still takes ! for an earlier command.
        *!*) printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")" ;;
        *) printf '"%s"' "$(printf '%s' "$1" | sed 's/[\\"$`]/\\&/g')" ;;
      esac ;;
    "$1") printf '%s' "$1" ;;
    *) printf '~/%s' "${1#"$home"/}" ;;
  esac
}

# Ends with $1, which says what is wrong and what to do, and then with this command and its arguments,
# as they work in a new terminal too.
stop() {
  printf '%s\n' "$1" >&2
  shift
  if [ "$script" = --which ]; then
    again=$1
  else
    again="sh $(typed "$root/scripts/$(basename "$script" .mjs).sh")"
    for word in "$@"; do
      # A new terminal starts in another folder, so a path is made whole. The words of the first two are
      # paths, also when nothing is there.
      case $script:$word in
        *: | *:[/-]*) ;;
        lib/move.mjs:* | lib/update.mjs:* | *:./* | *:../*) word=$PWD/$word ;;
        *) [ ! -e "$word" ] || word=$PWD/$word ;;
      esac
      again="$again $(typed "$word")"
    done
  fi
  printf '  %s\n' "$again" >&2
  exit 1
}

if ! command -v node >/dev/null 2>&1; then
  stop "$app needs Node.js $least or newer, and there is none on this computer. Get it from https://nodejs.org. Then open a new terminal and run:" "$@"
fi

# The number alone, whatever a wrapper around Node.js says before it.
version=$(exec 2>/dev/null; node -v | sed -n 's/^v\([0-9][0-9.]*\)[^[:space:]]*$/\1/p')
if [ -z "$version" ]; then
  # It is there and does not start. Its own words say why, and for some of them one command helps.
  said=$(exec 2>&1; node -v | head -n 20)
  todo='Put that right, or get one made for this computer from https://nodejs.org. When node --version prints a number, run this again:'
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
      todo='It is made for a newer system than this one. Update the system, then run this again:' ;;
  esac
  [ -z "$help" ] || todo="Run this first:
  $help
Then run your command again:"
  # A shell that could not start it puts the name and the line of this file before its words.
  first=$(printf '%s\n' "${said:-nothing}" | sed -n '/[^[:space:]]/{s/^.*run\.sh: [line 0-9]*: //;p;q;}')
  stop "The Node.js at $(command -v node) does not start. It says:
  $first
$todo" "$@"
fi
if [ "${version%%.*}" -lt "$least" ]; then
  stop "$app needs Node.js $least or newer, and this is Node.js $version. Get the new one from https://nodejs.org. Then open a new terminal and run:" "$@"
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
