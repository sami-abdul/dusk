#!/bin/sh
# Gives the copy in this folder an empty inbox, and keeps the one it has in backups/. Asks before it
# changes anything.
#
#   sh scripts/start-over.sh [--with <copy>] [--yes]
#
#   --with <copy>  take the inbox of a copy instead: a name in backups/, or a folder that remove.sh made
#   --yes          do it without questions
exec sh "$(dirname -- "$0")/lib/run.sh" lib/start-over.mjs "$@"
