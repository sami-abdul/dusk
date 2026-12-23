#!/bin/bash
# Says which Mac this is: what is preinstalled, what a new Terminal finds, and how far macOS lets a
# program go. It prints chosen facts only, never the environment, because the logs are public.
set -u
say() { printf '\n== %s\n' "$*"; }

say "System"
sw_vers
uname -m
sysctl -n machdep.cpu.brand_string hw.ncpu hw.memsize
csrutil status
id -un
dscl . -read "/Users/$(id -un)" UserShell NFSHomeDirectory

say "Session"
launchctl managername
launchctl print "gui/$(id -u)" 2>/dev/null | sed -n '1,6p'
stat -f '%Su is signed in at the screen' /dev/console

say "What a new Terminal has"
cat /etc/paths
for f in /etc/paths.d/*; do [ -f "$f" ] && { echo "-- $f"; cat "$f"; echo; }; done
ls -la "$HOME" | awk '{print $NF}' | tr '\n' ' '; echo
clean() { env -i HOME="$HOME" USER="$(id -un)" LOGNAME="$(id -un)" SHELL=/bin/zsh TERM=xterm-256color /bin/zsh -l -i -c "$1" 2>&1; }
clean 'print -r -- "PATH $PATH"; for t in node npm pnpm brew git gh uv ffmpeg python3 claude codex linear tailscale; do print -r -- "$t: $(whence -p $t || echo none)"; done'

say "Tools of the Mac that differ from Linux"
for t in sed date stat readlink ps lsof grep awk tar script expect sqlite3 security launchctl plutil shasum sha256sum timeout flock realpath mktemp; do
  printf '%s: %s\n' "$t" "$(command -v "$t" || echo none)"
done
readlink /tmp /var /etc

say "Browsers and apps"
ls /Applications | tr '\n' ',' ; echo
