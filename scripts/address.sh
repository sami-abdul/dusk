#!/bin/sh
# Says at which address your phone and your other computers open the app, and starts it again with it.
#
#   sh scripts/address.sh https://laptop.example.ts.net
#
# The address goes into the settings. Run this again when it changes.
exec sh "$(dirname -- "$0")/lib/run.sh" lib/address.mjs "$@"
