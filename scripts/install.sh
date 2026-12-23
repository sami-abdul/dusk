#!/bin/sh
# Builds the copy in this folder and starts it. Asks before it changes anything.
#
#   sh scripts/install.sh [--yes] [--no-service] [--port <number>]
#
#   --yes             do it without questions
#   --no-service      do not start it at every login; you start it with: sh scripts/start.sh
#   --port <number>   another port than 8470, kept in the settings
exec sh "$(dirname -- "$0")/lib/run.sh" lib/install.mjs "$@"
