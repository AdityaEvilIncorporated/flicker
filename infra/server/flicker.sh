#!/bin/bash
# Runs on the server, as root. Installed by setup.sh as /usr/local/sbin/flicker.
#   flicker settings            read settings from stdin (NAME=value lines) and save them
#   flicker install FILE SHA    install a release file, and go back by itself if it is not healthy
#                               add without-backup only to repair the backup itself
#   flicker rollback            go back to the release before this one
#   flicker superadmin          make someone a superadmin of the admin panel: reads their email
#                               address and their name from stdin, on two lines
#   flicker status              what is running
set -euo pipefail

ROOT=/opt/flicker
SETTINGS=/etc/flicker
SOCKET=%2Frun%2Fpostgresql
HEALTH=http://127.0.0.1:3000/api/health
TUNNEL=http://127.0.0.1:20241/ready
API_NAMES='FLICKER_AUTH_SECRET FLICKER_AUTH_BASE_URL FLICKER_ALLOWED_ORIGINS BREVO_API_KEY BREVO_SENDER_EMAIL BREVO_SENDER_NAME'
BACKUP_NAMES='FLICKER_BACKUP_BUCKET FLICKER_BACKUP_PUBLIC_KEY'

die() {
  echo "$1" >&2
  exit 1
}

# One at a time: two installs together could leave half of each.
lock() {
  exec 9>/run/lock/flicker
  flock -n 9 || die 'Another flicker command is running'
}

running() { basename "$(readlink "$ROOT/current" 2>/dev/null || true)"; }

# The release the program was really started from, whatever the link says.
started() { basename "$(readlink "/proc/$(systemctl show -p MainPID --value flicker-api)/cwd" || true)"; }

# Swaps the link in one step, so there is never a moment without a release.
point_to() {
  # -n and -T: a link left by an install that was cut off is replaced, not followed.
  ln -sfnT "$ROOT/releases/$1" "$ROOT/current.new"
  mv -T "$ROOT/current.new" "$ROOT/current"
}

# Healthy means: both databases answer, a change from an unknown page is refused, ten times in a
# row over ten seconds, and the program was not restarted meanwhile (L-090, L-101).
healthy() {
  local good=0 tries=0 before after status
  before=$(systemctl show -p NRestarts --value flicker-api)
  while [ "$good" -lt 10 ]; do
    tries=$((tries + 1))
    [ "$tries" -le 40 ] || return 1
    sleep 1
    status=$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$HEALTH" || true)
    if [ "$status" = 200 ]; then good=$((good + 1)); else good=0; fi
  done
  status=$(curl -s -o /dev/null -m 5 -w '%{http_code}' -X POST "$HEALTH" || true)
  [ "$status" = 403 ] || return 1
  after=$(systemctl show -p NRestarts --value flicker-api)
  [ "$before" = "$after" ]
}

# The tunnel program answers 200 only while it is connected to Cloudflare.
connected() {
  local tries
  for tries in $(seq 30); do
    [ "$(curl -s -o /dev/null -m 2 -w '%{http_code}' "$TUNNEL" || true)" != 200 ] || return 0
    [ "$tries" = 30 ] || sleep 1
  done
  return 1
}

start_release() {
  point_to "$1"
  # A program that failed five times quickly is not started again until this is cleared.
  systemctl reset-failed flicker-api 2>/dev/null || true
  systemctl restart flicker-api && healthy && [ "$(started)" = "$1" ]
}

# Nothing in a value may start a second setting or change its meaning, here or in a shell. So only
# printable characters, without quotes, \, $ and the like. The name in emails may have spaces inside.
allowed() {
  case "$1" in
    BREVO_SENDER_NAME) [[ "$2" =~ ^[A-Za-z0-9]([A-Za-z0-9\ .,_+-]*[A-Za-z0-9.])?$ ]] ;;
    *) [[ "$2" =~ ^[A-Za-z0-9._:/,@+=-]+$ ]] ;;
  esac
}

save_settings() {
  local line name value api='' backup='' token='' seen=' ' file
  while IFS= read -r line || [ -n "$line" ]; do
    [ -n "$line" ] || continue
    # The name is checked first, and an unknown one never shown: it could be part of a secret.
    name=${line%%=*}
    [[ "$line" == *=* && " $API_NAMES $BACKUP_NAMES TUNNEL_TOKEN " == *" $name "* ]] ||
      die 'A line is not NAME=value with a name this server knows'
    value=${line#*=}
    allowed "$name" "$value" || die "The value of $name is empty or has a character that is not allowed"
    [[ "$seen" != *" $name "* ]] || die "$name was given twice"
    seen+="$name "
    if [[ " $API_NAMES " == *" $name "* ]]; then
      # In quotes, so that a space belongs to the value.
      api+="$name=\"$value\""$'\n'
    elif [[ " $BACKUP_NAMES " == *" $name "* ]]; then
      backup+="$name=$value"$'\n'
    else
      token=$value
    fi
  done
  [ -n "$api$backup$token" ] || die 'No settings were given'
  # Everything is checked before anything is written.
  if [ -n "$api" ]; then
    for name in $API_NAMES; do
      [[ "$seen" == *" $name "* ]] || die "$name is missing"
    done
  fi
  if [ -n "$backup" ]; then
    for name in $BACKUP_NAMES; do [[ "$seen" == *" $name "* ]] || die "$name is missing"; done
  fi

  # The old ones are kept until the server is healthy with the new ones.
  rm -rf /etc/flicker/before
  mkdir -m 700 /etc/flicker/before
  for file in api.env backup.env tunnel.env; do
    [ ! -f "$SETTINGS/$file" ] || cp -p "$SETTINGS/$file" /etc/flicker/before/
  done
  [ -z "$api" ] || write_private api.env "$api"
  [ -z "$backup" ] || write_private backup.env "$backup"
  [ -z "$token" ] || write_private tunnel.env "TUNNEL_TOKEN=$token"
  if [ -e "$ROOT/current" ] && ! restart_all; then
    for file in api.env backup.env tunnel.env; do
      [ ! -f "/etc/flicker/before/$file" ] || mv "/etc/flicker/before/$file" "$SETTINGS/$file"
    done
    restart_all || die 'Not healthy with the new settings, nor with the old ones, which are back. Look at: journalctl -u flicker-api -n 50'
    die 'Not healthy with these settings. The old ones are back.'
  fi
  rm -rf /etc/flicker/before
  echo 'Settings saved'
}

restart_all() {
  systemctl reset-failed flicker-api flicker-tunnel 2>/dev/null || true
  systemctl restart flicker-api flicker-tunnel && healthy || return 1
  [ ! -f "$SETTINGS/tunnel.env" ] || connected || {
    echo 'The tunnel is not connected to Cloudflare' >&2
    return 1
  }
}

write_private() {
  (umask 077 && printf '%s' "$2" >"$SETTINGS/$1.new")
  mv "$SETTINGS/$1.new" "$SETTINGS/$1"
}

install_release() {
  local file=${1:-} sha=${2:-} option=${3:-} version previous dir
  [ -f "$file" ] && [[ "$sha" =~ ^[0-9a-f]{64}$ ]] || die 'Usage: flicker install FILE SHA256'
  [ -z "$option" ] || [ "$option" = without-backup ] || die 'The only option is without-backup'
  [ -f "$SETTINGS/api.env" ] || die 'Send the settings first'
  echo "$sha  $file" | sha256sum --check --quiet || die 'The file is not the one that was built'
  version=$(tar -xzOf "$file" ./VERSION)
  [[ "$version" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{12}$ ]] || die 'The release has no proper version'
  previous=$(running)
  [ "$version" != "$previous" ] || die "$version is already running"

  dir="$ROOT/releases/$version"
  rm -rf "$dir" "$dir.part"
  mkdir "$dir.part"
  tar -xzf "$file" -C "$dir.part" --no-same-owner --no-same-permissions
  chmod -R u=rwX,go=rX "$dir.part"
  mv "$dir.part" "$dir"

  if [ -n "$previous" ] && [ -f "$SETTINGS/backup.env" ] && [ -z "$option" ]; then
    echo 'Backing up first'
    [ -f "$ROOT/current/infra/backup/src/cli.mjs" ] || die 'Backups are set up but the running release has none'
    # Several installs in a short time must not run into the limit on starts.
    systemctl reset-failed flicker-backup 2>/dev/null || true
    systemctl start flicker-backup || die 'The backup failed, so nothing was changed'
  fi

  echo 'Preparing the databases'
  # The checks inside use the same programs as the server, but other rights.
  local node="$ROOT/node/bin/node" cli="$dir/packages/db/src/cli.mjs"
  (cd / && runuser -u postgres -- env FLICKER_SETUP_URL="postgresql://postgres@$SOCKET/postgres" \
    "$node" "$cli" setup)
  if [ -f "$dir/infra/backup/src/cli.mjs" ]; then
    (cd / && runuser -u postgres -- env FLICKER_SUPERUSER_URL="postgresql://postgres@$SOCKET/postgres" \
      "$node" "$dir/infra/backup/src/cli.mjs" role)
  fi
  (cd / && runuser -u flicker-migrate -- env \
    FLICKER_CONTROL_OWNER_URL="postgresql://flicker_owner@$SOCKET/flicker_control" \
    FLICKER_DATA_OWNER_URL="postgresql://flicker_owner@$SOCKET/flicker_data" \
    "$node" "$cli" migrate) || die 'The databases could not be prepared. The old release keeps running.'

  echo "Starting $version"
  if start_release "$version"; then
    # What `rollback` returns to. The release that was running, not simply the next newest one.
    [ -z "$previous" ] || printf '%s' "$previous" >"$ROOT/previous"
    systemctl start flicker-tunnel 2>/dev/null || true
    remove_old
    echo "Running $version"
    # Not a fault of the release, so it stays. But nobody can reach it yet.
    connected || die 'But the tunnel is not connected to Cloudflare. Look at: journalctl -u flicker-tunnel -n 50'
    return
  fi
  if [ -n "$previous" ]; then
    echo 'Not healthy, going back' >&2
    start_release "$previous" || die "Going back to $previous failed too. Look at: journalctl -u flicker-api -n 50"
    die "$version was not healthy. $previous is running again."
  fi
  systemctl stop flicker-api
  rm -f "$ROOT/current"
  die "$version was not healthy, and there is no older release. Look at: journalctl -u flicker-api -n 50"
}

rollback() {
  local now target
  now=$(running)
  target=$(cat "$ROOT/previous" 2>/dev/null || true)
  [ -n "$target" ] && [ -d "$ROOT/releases/$target" ] && [ "$target" != "$now" ] || die 'There is no release to go back to'
  # Tables are not changed back. That is safe because a release never breaks the one before it.
  start_release "$target" || {
    start_release "$now" || true
    die "$target is not healthy. $now was started again."
  }
  rm -f "$ROOT/previous"
  echo "Running $target"
}

remove_old() {
  local keep_a keep_b name
  keep_a=$(running)
  keep_b=$(cat "$ROOT/previous" 2>/dev/null || true)
  for name in "$ROOT"/releases/*; do
    name=$(basename "$name")
    [ "$name" = "$keep_a" ] || [ "$name" = "$keep_b" ] || rm -rf "${ROOT:?}/releases/$name"
  done
}

superadmin() {
  local release
  release="$ROOT/releases/$(running)"
  [ -f "$release/packages/db/src/cli.mjs" ] || die 'Install a release first'
  (cd / && runuser -u flicker-migrate -- env \
    FLICKER_CONTROL_OWNER_URL="postgresql://flicker_owner@$SOCKET/flicker_control" \
    "$ROOT/node/bin/node" "$release/packages/db/src/cli.mjs" superadmin)
}

status() {
  echo "Release: $(running)"
  for unit in flicker-api flicker-tunnel postgresql@16-main flicker-backup.timer flicker-deleted.timer; do
    echo "$unit: $(systemctl is-active "$unit" || true)"
  done
  echo "Tunnel: $(curl -s -m 2 "$TUNNEL" || echo 'no answer')"
  echo "Last backup: $(systemctl show -p ExecMainExitTimestamp --value flicker-backup) ($(systemctl show -p Result --value flicker-backup))"
  echo "Last list of deleted customers: $(systemctl show -p ExecMainExitTimestamp --value flicker-deleted) ($(systemctl show -p Result --value flicker-deleted))"
  echo "Health: $(curl -s -m 5 "$HEALTH" || echo 'no answer')"
  df -h --output=avail / | tail -1 | sed 's/^ */Free disk: /'
  free -m | awk '/^Mem/{print "Free memory: " $7 " MB"}'
}

[ "$(id -u)" = 0 ] || die 'Run this with sudo'
case "${1:-}" in
  settings) lock; save_settings ;;
  install) lock; install_release "${2:-}" "${3:-}" "${4:-}" ;;
  rollback) lock; rollback ;;
  superadmin) lock; superadmin ;;
  status) status ;;
  *) die 'Usage: flicker settings | install FILE SHA256 | rollback | superadmin | status' ;;
esac
