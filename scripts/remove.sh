#!/bin/sh
# Takes the copy in this folder off this computer, and keeps a copy of your inbox and settings in your
# home folder. Asks before it changes anything.
#
#   sh scripts/remove.sh [--keep-nothing] [--yes]
#
#   --keep-nothing  delete your inbox and settings too, for good
#   --yes           do it without questions
exec sh "$(dirname -- "$0")/lib/run.sh" lib/remove.mjs "$@"
