#!/usr/bin/env bash
# Keeps the app running after the terminal or agent that started it closes, and starts it at login.
# It installs a per-user service: a launchd agent on macOS, a systemd user unit on Linux. No sudo.
#
#   scripts/keep-running.sh start [--name <name>]   write the service and start it, the same as install
#   scripts/keep-running.sh stop [--name <name>]    stop it until the next start, the same as uninstall
#   scripts/keep-running.sh status [--name <name>]  say whether it is installed and running
#
# `scripts/install.sh` builds the app and then runs this. The service runs `server/dist/start.js` from
# this folder with the `node` found now, and keeps the PATH of this shell so the app finds the same
# tools. After changing Node.js, run install again. It never touches a service file it did not write.

# Started with `sh`, like the other scripts, which is not bash on every system.
[ -n "${BASH_VERSION:-}" ] || exec bash "$0" "$@"
set -euo pipefail

NAME="command-inbox"
ACTION="${1:-}"
shift || true
while [ $# -gt 0 ]; do
  case "$1" in
    --name)
      NAME="${2:-}"
      shift 2 || { echo "--name needs a value." >&2; exit 2; }
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

case "$NAME" in
  '' | -* | .* | *[!A-Za-z0-9._-]*)
    echo "The name may use only letters, digits, dots, dashes and underscores, and must start with a letter or digit." >&2
    exit 2
    ;;
esac

# Overridable so tests can run in a scratch HOME without reaching a real service manager.
OS="${KEEP_RUNNING_OS:-$(uname -s)}"
SYSTEMCTL="${KEEP_RUNNING_SYSTEMCTL:-systemctl}"
LAUNCHCTL="${KEEP_RUNNING_LAUNCHCTL:-launchctl}"
# This folder is there while systemd runs services for this account. WSL and containers can be without it.
SYSTEMD="${KEEP_RUNNING_SYSTEMD:-/run/user/$(id -u)/systemd}"
# How many seconds launchd gets to let a stopped job go, and then to take the new one.
WAIT="${KEEP_RUNNING_WAIT:-30}"
MARK="Written by scripts/keep-running.sh"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
ENTRY="$ROOT/server/dist/start.js"

# A command of this folder as a person can type it in any folder, the same as command() in lib/product.mjs.
typed() {
  local file="$ROOT/scripts/$1"
  case "${file#"$HOME"/}" in
    *[!A-Za-z0-9_./:=-]*)
      case "$file" in
        # In double quotes a terminal still takes ! for an earlier command.
        *!*) file="'$(printf '%s' "$file" | sed "s/'/'\\\\''/g")'" ;;
        *) file="\"$(printf '%s' "$file" | sed 's/[\\"$`]/\\&/g')\"" ;;
      esac
      ;;
    "$file") ;;
    *) file="~/${file#"$HOME"/}" ;;
  esac
  echo "sh $file${2:+ $2}"
}

# What a person types to install this service again, to start it after a stop, and to do once more what
# was asked for now.
NAMED=""
[ "$NAME" = "command-inbox" ] || NAMED=" --name $NAME"
INSTALL="$(typed keep-running.sh "install$NAMED")"
START="$(typed keep-running.sh "start$NAMED")"
AGAIN="$(typed keep-running.sh "$ACTION$NAMED")"

# The product name, from the brand file, so a rename reaches this script too.
APP="$(sed -n "s/^  name: '\(.*\)',\$/\1/p" "$ROOT/packages/shared/src/brand.ts" 2>/dev/null || true)"
[ -n "$APP" ] || APP="The app"

usage() {
  sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# Refuses to replace a file this script did not write, such as a service set up by hand.
check_ours() {
  local file="$1"
  if [ -e "$file" ] && ! grep -q "$MARK" "$file"; then
    echo "$file already exists and was not written by this script, so it is left alone." >&2
    echo "Pick another name with --name, or remove that service yourself first." >&2
    exit 1
  fi
}

# Sets LOADED_FROM to the plist launchd loaded this label from, "(no plist)" for a job that names
# none, or nothing when no job holds the label. It fails on any other answer from launchctl, since
# guessing "not loaded" could report a removal that never happened.
LOADED_FROM=""
mac_loaded_from() {
  local out code=0
  out="$("$LAUNCHCTL" print "gui/$(id -u)/$NAME" 2>/dev/null)" || code=$?
  LOADED_FROM=""
  [ "$code" -eq 113 ] && return 0
  [ "$code" -eq 0 ] || return "$code"
  # No pipe here: a reader that stops early would break a long launchctl answer with SIGPIPE.
  LOADED_FROM="$(awk '/^[[:space:]]*path = /{sub(/^[[:space:]]*path = /, ""); print; f = 1; exit} END {if (!f) print "(no plist)"}' <<<"$out")"
}

# The same, for use before anything is changed.
mac_must_say_loaded_from() {
  local code=0
  mac_loaded_from || code=$?
  [ "$code" -eq 0 ] && return 0
  echo "launchctl could not say whether a $NAME job is loaded (exit $code), so nothing was changed." >&2
  exit 1
}

# The same file however $HOME is spelled.
canonical() {
  local dir
  dir="$(cd "$(dirname "$1")" 2>/dev/null && pwd -P)" || { printf '%s\n' "$1"; return; }
  printf '%s/%s\n' "$dir" "$(basename "$1")"
}

# Refuses to touch a loaded job unless launchd loaded it from our plist's path. check_ours has
# already refused a file there that this script did not write.
check_loaded_ours() {
  local plist="$1"
  mac_must_say_loaded_from
  [ -n "$LOADED_FROM" ] || return 0
  if [ "$(canonical "$LOADED_FROM")" != "$(canonical "$plist")" ]; then
    echo "launchd already runs a job named $NAME, loaded from $LOADED_FROM. It was not set up by this script, so it is left alone." >&2
    echo "Pick another name with --name, or stop that job yourself first." >&2
    exit 1
  fi
}

# Stops our loaded job and waits until launchd has let it go, or says it could not.
stop_mac() {
  local uid end code=0
  uid="$(id -u)"
  mac_must_say_loaded_from
  [ -n "$LOADED_FROM" ] || return 0
  "$LAUNCHCTL" bootout "gui/$uid/$NAME" >/dev/null 2>&1 || code=$?
  case "$code" in
    # 36 and 37 say that launchd is still stopping it, 3 and 113 that the job is gone already.
    0 | 3 | 36 | 37 | 113) ;;
    *)
      echo "launchd could not stop the $NAME job, so nothing was changed. Run this again: $AGAIN" >&2
      echo "If that does not help, stop the job with: launchctl bootout gui/$uid/$NAME" >&2
      exit 1
      ;;
  esac
  # bootout can return before launchd has let the job go, and loading it again before then fails.
  end=$((SECONDS + WAIT))
  while ! mac_loaded_from || [ -n "$LOADED_FROM" ]; do
    if [ "$SECONDS" -ge "$end" ]; then
      echo "The $NAME job has not stopped after $WAIT seconds, so its file was left as it is. Wait a moment, then run this again: $AGAIN" >&2
      exit 1
    fi
    sleep 0.2
  done
}

# Loads our plist. For a while after launchd let go of a label it answers "Input/output error" when
# the same label is loaded again, so a refusal is tried again until the time is up.
load_mac() {
  local plist="$1" uid end said waiting=""
  uid="$(id -u)"
  end=$((SECONDS + WAIT))
  until said="$("$LAUNCHCTL" bootstrap "gui/$uid" "$plist" 2>&1)"; do
    # An answer such as "already in progress" can mean that launchd has the job after all.
    if mac_loaded_from && [ "$(canonical "$LOADED_FROM")" = "$(canonical "$plist")" ]; then return 0; fi
    if [ "$SECONDS" -ge "$end" ]; then
      echo "launchd did not take the $NAME job: $said" >&2
      echo "$APP does not run in the background now. Wait a minute, then run: $INSTALL" >&2
      exit 1
    fi
    [ -n "$waiting" ] || echo "launchd is not ready for $NAME yet. Trying again for up to $WAIT seconds."
    waiting=1
    sleep 0.5
  done
}

# The Node.js that the service will start with, or in words what is wrong with it.
find_node() { sh "$ROOT/scripts/lib/run.sh" --which "$INSTALL"; }

# Why the service cannot start again with the Node.js in its file, or nothing. $1 is that Node.js, and
# empty when the file does not say it. $2 is the PATH in the file, which a wrapper around Node.js may need.
node_problem() {
  local version=""
  [ -n "$1" ] || return 0
  # Asked the way the service starts it: in this folder, and without what only this terminal sets.
  version="$(exec 2>/dev/null; cd "$ROOT"; unset NODE_OPTIONS LD_LIBRARY_PATH; PATH="${2:-$PATH}" "$1" -v | sed -n '/^v[0-9]/p')" || true
  [ -z "$version" ] || return 0
  if [ -x "$1" ]; then
    echo "the Node.js of the $NAME service at $1 does not start. Run: $INSTALL"
  else
    echo "the Node.js of the $NAME service is gone from $1. Run: $INSTALL"
  fi
}

need_build() {
  if [ ! -f "$ENTRY" ]; then
    echo "$APP is not built yet. Run: $(typed install.sh)" >&2
    exit 1
  fi
}

# Stops when a copy in another folder has the port, since the service would start this one again and again.
# The service knows only the PATH of this terminal, so the port is the one in the settings.
refuse_other_copy() {
  local said code=0
  said="$(env -u COMMAND_INBOX_PORT -u COMMAND_INBOX_HOST -u COMMAND_INBOX_CONFIG "$1" "$ROOT/scripts/lib/other-copy.mjs" 2>&1)" || code=$?
  # Any other code says that this could not be told, and then the service may still work.
  if [ "$code" -eq 3 ]; then
    echo "$said" >&2
    exit 1
  fi
}

# Whether this copy runs in a terminal now, as the server notes next to the inbox. The service cannot
# start before that one is stopped, and it tries again every few seconds. $1 is the Node.js to ask with.
runs_in_terminal() {
  "$1" -e 'const { pid, parent } = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    if (!parent) process.exit(1);
    process.kill(pid, 0);
    process.kill(parent, 0);' "$ROOT/data/running.json" 2>/dev/null
}

# $1 is the Node.js, and $2 what this system calls the service.
say_installed() {
  if runs_in_terminal "$1"; then
    echo "The $2 $NAME starts $APP when you log in."
    echo "$APP still runs in a terminal now. Press Ctrl+C there, and the service takes over within a few seconds."
  else
    echo "$APP runs now, and starts by itself whenever you log in."
    echo "Service: $2 $NAME"
  fi
}

say_removed() {
  local node
  node="$(command -v node || true)"
  # The service may have waited for a copy in a terminal, which goes on without it.
  if [ "$ACTION" = stop ] && [ -n "$node" ] && runs_in_terminal "$node"; then
    echo "$APP no longer starts when you log in, but it still runs in a terminal now. Press Ctrl+C there to stop it. To have it start by itself again, run: $START"
  elif [ "$ACTION" = stop ]; then
    echo "$APP is stopped, and stays off when you log in. Your inbox stays as it is. To start it again, run: $START"
  else
    echo "Removed the $NAME service. $APP no longer starts on its own."
  fi
}

say_off() { echo "No $NAME service is installed, so $APP does not start by itself. To start it now and at every login, run: $START"; }

say_none() { echo "No $NAME service is installed. If $APP runs in a terminal, press Ctrl+C there to stop it."; }

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'
}

# systemd expands % specifiers everywhere.
systemd_path() { printf '%s' "$1" | sed -e 's/%/%%/g'; }

# A command or environment word in quotes, with C-style escapes. systemd also expands $VAR there.
systemd_quote() {
  printf '"%s"' "$(printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' -e 's/%/%%/g' -e 's/\$/$$/g')"
}

linux_unit() { printf '%s/systemd/user/%s.service\n' "${XDG_CONFIG_HOME:-$HOME/.config}" "$NAME"; }
mac_plist() { printf '%s/Library/LaunchAgents/%s.plist\n' "$HOME" "$NAME"; }
mac_log() { printf '%s/Library/Logs/%s.log\n' "$HOME" "$NAME"; }

install_linux() {
  local unit node
  unit="$(linux_unit)"
  check_ours "$unit"
  need_build
  node="$(find_node)"
  refuse_other_copy "$node"
  # The file alone starts nothing, and every other command would ask systemd about its service.
  if ! "$SYSTEMCTL" --user show-environment >/dev/null; then
    echo "$APP cannot start by itself here, for the reason above. To run it in this terminal, run: $(typed start.sh)" >&2
    echo "If you came to this account with su or sudo, log in to it directly. Then run: $AGAIN" >&2
    exit 1
  fi
  mkdir -p "$(dirname "$unit")"
  cat >"$unit" <<EOF
# $MARK. Remove it with: scripts/keep-running.sh uninstall --name $NAME
[Unit]
Description=$APP for T3 Code ($NAME)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$(systemd_path "$ROOT")
ExecStart=$(systemd_quote "$node") $(systemd_quote "$ENTRY")
Environment=$(systemd_quote "PATH=$PATH")
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF
  "$SYSTEMCTL" --user daemon-reload
  "$SYSTEMCTL" --user enable "$NAME.service"
  # A restart, not a start: a running copy would otherwise keep the old command after a reinstall.
  "$SYSTEMCTL" --user restart "$NAME.service"
  say_installed "$node" "systemd user service"
  echo "Logs: journalctl --user -u $NAME -f"
  echo "To keep it running after you log out too, run: loginctl enable-linger $(id -un)"
}

uninstall_linux() {
  local unit
  unit="$(linux_unit)"
  if [ ! -e "$unit" ]; then
    say_none
    return 0
  fi
  check_ours "$unit"
  # Nothing here can stop a service whose file is gone, so the file stays until systemd says it is off.
  # Where systemd runs nothing for this account, no service runs either, and the file only stands in the way.
  if ! "$SYSTEMCTL" --user disable --now "$NAME.service" && [ -d "$SYSTEMD" ]; then
    case "$("$SYSTEMCTL" --user is-active "$NAME.service" 2>/dev/null)" in
      inactive | failed | unknown) ;;
      *)
        echo "systemd did not stop $APP, for the reason above. If you came to this account with su or sudo, log in to it directly. Then run: $AGAIN" >&2
        exit 1
        ;;
    esac
  fi
  rm -f "$unit"
  "$SYSTEMCTL" --user daemon-reload || true
  say_removed
}

# The other way round from systemd_quote, for what is between the quotes.
systemd_plain() { sed -e 's/\$\$/$/g' -e 's/%%/%/g' -e 's/\\\(.\)/\1/g'; }

# The Node.js that a unit of this script starts, and the PATH it starts it with.
linux_node() {
  grep -q "$MARK" "$1" || return 0
  sed -n 's/^ExecStart="\(.*\)" ".*"$/\1/p' "$1" | systemd_plain
}
linux_path() { sed -n 's/^Environment="PATH=\(.*\)"$/\1/p' "$1" | systemd_plain; }

status_linux() {
  local unit why
  unit="$(linux_unit)"
  if [ ! -e "$unit" ]; then
    say_off
    return 0
  fi
  "$SYSTEMCTL" --user --no-pager status "$NAME.service" || true
  why="$(node_problem "$(linux_node "$unit")" "$(linux_path "$unit")")"
  [ -z "$why" ] || echo "$APP cannot start again: $why"
}

install_mac() {
  local plist node log
  plist="$(mac_plist)"
  check_ours "$plist"
  check_loaded_ours "$plist"
  need_build
  node="$(find_node)"
  refuse_other_copy "$node"
  log="$(mac_log)"
  mkdir -p "$(dirname "$plist")" "$(dirname "$log")"
  # A loaded copy of an older file would keep running the old command.
  stop_mac
  cat >"$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- $MARK. Remove it with the script's uninstall action. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$(xml_escape "$NAME")</string>
  <key>ProgramArguments</key>
  <array>
    <string>$(xml_escape "$node")</string>
    <string>$(xml_escape "$ENTRY")</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$(xml_escape "$ROOT")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(xml_escape "$PATH")</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$log")</string>
</dict>
</plist>
EOF
  load_mac "$plist"
  say_installed "$node" "launchd agent"
  echo "Logs: $log"
}

uninstall_mac() {
  local plist
  plist="$(mac_plist)"
  check_ours "$plist"
  mac_must_say_loaded_from
  if [ ! -e "$plist" ] && [ -z "$LOADED_FROM" ]; then
    say_none
    return 0
  fi
  if [ ! -e "$plist" ] && [ "$(canonical "$LOADED_FROM")" != "$(canonical "$plist")" ]; then
    echo "No $NAME service from this script is installed. launchd runs a job by that name from $LOADED_FROM, and it is left alone."
    return 0
  fi
  check_loaded_ours "$plist"
  stop_mac
  rm -f "$plist"
  say_removed
}

# The other way round from xml_escape.
xml_plain() { sed -e 's/&lt;/</g' -e 's/&gt;/>/g' -e 's/&quot;/"/g' -e 's/&amp;/\&/g'; }

# The PATH that a plist of this script starts Node.js with.
mac_path() { sed -n '/<key>PATH<\/key>/{n;s/^[[:space:]]*<string>\(.*\)<\/string>$/\1/p;}' "$1" | xml_plain; }

# The Node.js that a plist of this script starts: the first of its ProgramArguments. Nothing when that
# is not a full path, since it then means a file in a folder that only launchd knows.
mac_node() {
  grep -q "$MARK" "$1" || return 0
  sed -n '/<key>ProgramArguments<\/key>/,/<\/array>/s/^[[:space:]]*<string>\(.*\)<\/string>$/\1/p' "$1" | sed -n '1{/^\//p;}' | xml_plain
}

status_mac() {
  local plist why job="" code=0
  plist="$(mac_plist)"
  if [ ! -e "$plist" ]; then
    say_off
    return 0
  fi
  # 113 says that launchd has no such job. Any other failure says nothing about it.
  job="$("$LAUNCHCTL" print "gui/$(id -u)/$NAME" 2>/dev/null)" || code=$?
  why="$(node_problem "$(mac_node "$plist")" "$(mac_path "$plist")")"
  if [ -n "$why" ]; then
    # What runs goes on without the file it was started from, until it is started again.
    if grep -Eq '^[[:space:]]*state = running' <<<"$job"; then
      echo "$APP still runs, but it cannot start again: $why"
    elif [ "$code" -eq 0 ] || [ "$code" -eq 113 ]; then
      echo "$APP cannot start: $why"
    else
      echo "launchctl could not say whether $APP still runs (exit $code), and it cannot start again: $why"
    fi
    echo "Logs: $(mac_log)"
  elif [ "$code" -eq 0 ]; then
    echo "The $NAME service is loaded. Logs: $(mac_log)"
  elif [ "$code" -eq 113 ]; then
    echo "The $NAME service is installed but not loaded. Run: $INSTALL"
  else
    echo "The $NAME service is installed. launchctl could not say whether it is loaded (exit $code). Logs: $(mac_log)"
  fi
}

case "$OS" in
  Darwin) PLATFORM=mac ;;
  Linux) PLATFORM=linux ;;
  *)
    echo "This script supports macOS and Linux. On $OS, run node server/dist/start.js under your own service manager." >&2
    exit 1
    ;;
esac

case "$ACTION" in
  install | start) "install_$PLATFORM" ;;
  uninstall | stop) "uninstall_$PLATFORM" ;;
  status) "status_$PLATFORM" ;;
  -h | --help | help) usage ;;
  *)
    usage >&2
    exit 2
    ;;
esac
