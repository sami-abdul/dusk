#!/bin/sh
# Moves the copy in this folder, with its inbox, to another folder on this computer. Asks before it
# changes anything.
#
#   sh scripts/move.sh <new folder> [--yes]
#
#   <new folder>  a folder that is not there yet
#   --yes         do it without questions
exec sh "$(dirname -- "$0")/lib/run.sh" lib/move.mjs "$@"
