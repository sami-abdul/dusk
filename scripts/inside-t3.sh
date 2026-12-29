#!/bin/sh
# Puts this app into the window of T3's desktop app: T3 Code's own interface with one more entry in its
# sidebar, which opens this app and says how many requests wait. This app's name and logo stand where
# T3 Code's stood. It fetches the ready build for your version of T3 Code and checks it. Settings has a
# button that does the same, and keeps it in step with T3 Code from then on.
#
#   sh scripts/inside-t3.sh [--app <app>] [--version <version>] [--folder <folder>] [--build] [--again]
#   sh scripts/inside-t3.sh --take-away [--folder <folder>]
#
#   --app <app>          the T3 Code app it is for, when there are several
#   --version <version>  for that version, without looking for an app
#   --folder <folder>    where all of it goes, instead of a folder of its own in your home folder
#   --build              make the build here, from T3 Code's source. That needs git, 5 GB and some minutes
#   --again              fetch or build it also when it is there already
#   --take-away          remove all of it. In T3 Code choose View > Restore Bundled Frontend first
#
# The ready builds come from the releases of this app on GitHub, and T3 Code's source from
# github.com/pingdotgg/t3code, at the tag of your version. It changes nothing in T3 Code. You choose the
# result there yourself, under View > Use Custom Frontend…. View > Restore Bundled Frontend always brings
# back its own. This is unofficial: it is not affiliated with, endorsed by or maintained by T3 Tools, Inc.
exec sh "$(dirname -- "$0")/lib/run.sh" lib/inside-t3.mjs "$@"
