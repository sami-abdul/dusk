#!/bin/sh
# Brings the copy in this folder to the newest version, and goes back by itself when that one does
# not start. Asks before it changes anything.
#
#   sh scripts/update.sh [<archive or folder>] [--yes] [--set-aside] [--folder <folder>]
#   sh scripts/update.sh --back [--yes]
#
#   <archive>          a .tar.gz, .tar or .zip of the new version, or a folder unpacked from one
#   --back             go back to the version before the last update
#   --yes              do it without questions
#   --set-aside        copy files you changed to backups/ and go on
#   --folder <folder>  update the copy in that folder instead of this one
exec sh "$(dirname -- "$0")/lib/run.sh" lib/update.mjs "$@"
