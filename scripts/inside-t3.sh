#!/bin/sh
# A trial: builds T3 Code's own interface with this app as a part of it. An entry in its sidebar opens this
# app in the window of T3's desktop app and says how many requests wait, and new ones show a notice. This
# app's name and logo stand where T3 Code's stood. Run it again after each update of T3 Code: until then
# T3 Code goes on with the interface of the version before.
#
#   sh scripts/inside-t3.sh [--app <app>] [--version <version>] [--folder <folder>] [--again]
#
#   --app <app>          the T3 Code app to build for, when there are several
#   --version <version>  build for that version, without looking for an app
#   --folder <folder>    where all of it goes, instead of a folder of its own in your home folder
#   --again              build it also when it is there already
#
# It takes T3 Code's source from github.com/pingdotgg/t3code, at the tag of your version, and changes
# nothing in T3 Code. You choose the result there yourself, under View > Use Custom Frontend.
# View > Restore Bundled Frontend always brings back its own.
exec sh "$(dirname -- "$0")/lib/run.sh" lib/inside-t3.mjs "$@"
