#!/bin/bash
# Runs on the server, as root, sent there by incident.mjs over its own connection. Reads the facts,
# the sign-ins and the logs of a time, and writes them to its output, compressed.
# It changes nothing: it makes no file, starts and stops nothing, and nothing has to be set up first.
# Usage: bash -s FROM TO, in seconds since 1970
set -uo pipefail
export LC_ALL=C TZ=UTC PATH=/usr/sbin:/usr/bin:/sbin:/bin
from=$1 to=$2
[ "$(id -u)" = 0 ] || { echo 'This needs sudo' >&2; exit 1; }

# After a break-in anything may be missing. One thing that cannot be read never stops the rest.
fact() {
  local value
  value=$(timeout 20 bash -c '"$@"' _ "${@:2}" 2>/dev/null | head -n 1 | cut -c 1-200) || true
  echo "$1=$value"
}
link() { basename "$(readlink "$1")"; }
api_folder() { link "/proc/$(systemctl show -p MainPID --value flicker-api)/cwd"; }
os_name() { . /etc/os-release && echo "$PRETTY_NAME"; }
program() { dpkg-query -W -f '${Version}' "$1"; }
log_time() { journalctl -q -o short-unix --no-pager "$@" | cut -d ' ' -f 1; }
lost() { journalctl -q -t systemd-journald -g Suppressed --since "@$from" --until "@$to" --no-pager -o cat | wc -l; }
# So that `timeout` can run them.
export -f link api_folder os_name program log_time lost
export from to

facts() {
  echo '##### facts'
  fact clock date +%s
  fact host hostname
  fact os os_name
  fact kernel uname -r
  fact up_since uptime -s
  fact release link /opt/flicker/current
  fact release_started api_folder
  fact node link /opt/flicker/node
  fact postgres program postgresql-16
  fact cloudflared program cloudflared
  for unit in flicker-api flicker-tunnel postgresql@16-main; do
    fact "service $unit" systemctl is-active "$unit"
  done
  fact logs_since log_time -n +1
  fact gaps lost
  echo '##### end of facts'
}

show() {
  echo "##### $1"
  timeout 60 "${@:2}" 2>&1 || echo '(could not be read, or not all of it)'
}

sign_ins() {
  local file
  show 'signed in now' who -a
  for file in /var/log/wtmp /var/log/wtmp.1; do
    [ ! -f "$file" ] || show "sign-ins, restarts and shutdowns in $file" last -F -i -w -f "$file"
  done
  for file in /var/log/btmp /var/log/btmp.1; do
    [ ! -f "$file" ] || show "refused sign-ins in $file" lastb -F -i -w -f "$file"
  done
  show 'sign-ins and commands with sudo, from the logs' journalctl -q --no-pager -o short-iso \
    --since "@$from" --until "@$to" -t sshd -t sshd-session -t sudo -t su -t login -t systemd-logind
}

# A line of JSON for each entry, with what only journald itself can write (_UID, _EXE, _PID): a
# program can claim any name, but not those.
logs() {
  local said code
  echo '##### logs'
  # It skips a damaged file with a word about it, and still ends with 0.
  {
    said=$(journalctl -q --no-pager -o json --all --since "@$from" --until "@$to" 2>&1 >&3)
    code=$?
  } 3>&1
  if [ -n "$said" ]; then
    printf '%s\n' "$said" | head -n 20 | sed 's/^/##### journalctl said: /'
    [ "$code" != 0 ] || code=1
  fi
  echo "##### end, journalctl ended with $code"
}

# The restaurants may still be at work, so everything else goes first.
renice -n 19 $$ >/dev/null 2>&1
ionice -c 3 -p $$ 2>/dev/null
{ facts; sign_ins; logs; } | gzip -c
