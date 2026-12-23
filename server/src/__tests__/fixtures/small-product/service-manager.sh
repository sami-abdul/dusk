#!/bin/sh
# Stands in for systemd and launchd in tests of the commands. It really starts and stops the program a
# service file names, starts it again when it ends, and keeps what it prints.
#   service-manager.sh systemctl|launchctl|journalctl <arguments of the real one>
tool=$1
shift
state=$STAND_IN_STATE
mkdir -p "$state"
# The real ones know nothing of what is set in the terminal.
unset COMMAND_INBOX_PORT COMMAND_INBOX_HOST COMMAND_INBOX_CONFIG

read_or() { cat "$state/$1" 2>/dev/null || echo "$2"; }
alive() { kill -0 "$(read_or "$1.manager" none)" 2>/dev/null; }

# service-manager.sh supervise <name> <program> [arguments]
if [ "$tool" = supervise ]; then
  name=$1
  shift
  child=
  ending=
  # Like systemd, it lets a program go on that was halted, so that it can end.
  trap 'ending=1; [ -z "$child" ] || { kill "$child"; kill -CONT "$child"; }' TERM
  while [ -z "$ending" ]; do
    "$@" >>"$state/$name.log" 2>&1 &
    child=$!
    echo "$child" >"$state/$name.pid"
    # A signal ends the first wait before the program has ended.
    while kill -0 "$child" 2>/dev/null; do wait "$child"; done
    rm -f "$state/$name.pid"
    child=
    [ -n "$ending" ] || sleep 0.3
  done
fi

# In a process of its own, so nothing waits for what it prints.
start() {
  sh "$0" supervise "$@" </dev/null >/dev/null 2>&1 &
  echo $! >"$state/$1.manager"
}

case $tool in
  systemctl)
    action=$2
    for last; do name=${last%.service}; done
    case $action in
      stop | restart | disable)
        if alive "$name"; then
          kill "$(read_or "$name.manager")"
          while alive "$name"; do sleep 0.02; done
        fi
        ;;
    esac
    case $action in
      start | restart)
        if ! alive "$name"; then
          eval "set -- $(sed -n 's/^ExecStart=//p' "$HOME/.config/systemd/user/$name.service")"
          start "$name" "$@"
        fi
        ;;
      show) printf 'MainPID=%s\nActiveState=%s\n' "$(read_or "$name.pid" 0)" "$(alive "$name" && echo activating || echo inactive)" ;;
    esac
    ;;
  launchctl)
    if [ "$1" = bootstrap ]; then
      file=$3
      name=$(sed -n '/<key>Label</{n;s/.*<string>\(.*\)<.*/\1/p;}' "$file")
      if alive "$name"; then
        echo 'Bootstrap failed: 5: Input/output error' >&2
        exit 5
      fi
      set --
      while IFS= read -r word; do set -- "$@" "$word"; done <<WORDS
$(sed -n '/<array>/,/<\/array>/s/.*<string>\(.*\)<.*/\1/p' "$file" | sed 's/&amp;/\&/g')
WORDS
      log=$(sed -n '/<key>StandardErrorPath</{n;s/.*<string>\(.*\)<.*/\1/p;}' "$file")
      [ -z "$log" ] || ln -sf "$log" "$state/$name.log"
      start "$name" "$@"
      echo "$file" >"$state/$name.file"
      exit
    fi
    name=${2##*/}
    if ! alive "$name"; then
      echo 'Could not find service' >&2
      exit 113
    fi
    # The real one can answer before the job is gone, too.
    if [ "$1" = bootout ]; then kill "$(read_or "$name.manager")"; fi
    if [ "$1" = print ]; then
      pid=$(read_or "$name.pid")
      now=${pid:+"state = running\n\tpid = $pid"}
      printf "gui/501/%s = {\n\tpath = %s\n\t${now:-state = spawn scheduled}\n}\n" "$name" "$(read_or "$name.file")"
    fi
    ;;
  journalctl)
    while [ "$1" != -u ]; do shift; done
    read_or "$2.log"
    ;;
esac
