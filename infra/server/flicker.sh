#!/bin/bash
# Runs on the server, as root. Installed by setup.sh as /usr/local/sbin/flicker.
#   flicker settings            read settings from stdin (NAME=value lines) and save them
#   flicker install FILE SHA    install a release file, and go back by itself if it is not healthy
#                               add without-backup only to repair the backup itself
#   flicker rollback            go back to the release before this one
#   flicker restore FILE SHA BACKUPS NAME
#                               put the backup NAME in place, out of the tar file BACKUPS, and run
#                               the release FILE on it. Reads from stdin the private backup key,
#                               then the names of the databases it may set aside, a line each.
#                               Those are renamed, not dropped, and come back if it fails.
#   flicker databases           the databases in use, and what they hold
#   flicker databases old       those that a restore has set aside
#   flicker drop-old            drop set-aside databases: reads their names from stdin
#   flicker superadmin          make someone a superadmin of the admin panel: reads their email
#                               address and their name from stdin, on two lines
#   flicker check-logs          whether the logs have room for 180 days. A timer runs it every hour
#   flicker status              what is running
set -euo pipefail

ROOT=/opt/flicker
SETTINGS=/etc/flicker
SOCKET=%2Frun%2Fpostgresql
HEALTH=http://127.0.0.1:3000/api/health
TUNNEL=http://127.0.0.1:20241/ready
API_NAMES='FLICKER_AUTH_SECRET FLICKER_AUTH_BASE_URL FLICKER_ALLOWED_ORIGINS BREVO_API_KEY BREVO_SENDER_EMAIL BREVO_SENDER_NAME'
# All or none: without them restaurants cannot pay online, and everything else works.
PAY_NAMES='RAZORPAY_KEY_ID RAZORPAY_KEY_SECRET RAZORPAY_WEBHOOK_SECRET'
# All or none as well: without them no WhatsApp message goes out by itself.
WHATSAPP_NAMES='WHATSAPP_BUSINESS_ID WHATSAPP_NUMBER_ID WHATSAPP_TOKEN WHATSAPP_APP_SECRET WHATSAPP_VERIFY_TOKEN WHATSAPP_GUEST_KEY WHATSAPP_LINKS'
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
    [[ "$line" == *=* && " $API_NAMES $PAY_NAMES $WHATSAPP_NAMES $BACKUP_NAMES TUNNEL_TOKEN " == *" $name "* ]] ||
      die 'A line is not NAME=value with a name this server knows'
    value=${line#*=}
    allowed "$name" "$value" || die "The value of $name is empty or has a character that is not allowed"
    [[ "$seen" != *" $name "* ]] || die "$name was given twice"
    seen+="$name "
    if [[ " $API_NAMES $PAY_NAMES $WHATSAPP_NAMES " == *" $name "* ]]; then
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
    if [[ "$seen" == *' RAZORPAY_'* ]]; then
      for name in $PAY_NAMES; do [[ "$seen" == *" $name "* ]] || die "$name is missing"; done
    fi
    if [[ "$seen" == *' WHATSAPP_'* ]]; then
      for name in $WHATSAPP_NAMES; do [[ "$seen" == *" $name "* ]] || die "$name is missing"; done
    fi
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

# These work on the variables of the command that calls them: file, sha, version, dir, previous.
check_release() {
  [ -f "$SETTINGS/api.env" ] || die 'Send the settings first'
  echo "$sha  $file" | sha256sum --check --quiet || die 'The file is not the one that was built'
  version=$(tar -xzOf "$file" ./VERSION)
  [[ "$version" =~ ^[0-9]{8}T[0-9]{6}Z-[0-9a-f]{12}$ ]] || die 'The release has no proper version'
  dir="$ROOT/releases/$version"
}

unpack_release() {
  rm -rf "$dir" "$dir.part"
  mkdir "$dir.part"
  tar -xzf "$file" -C "$dir.part" --no-same-owner --no-same-permissions
  chmod -R u=rwX,go=rX "$dir.part"
  mv "$dir.part" "$dir"
}

prepare_databases() {
  echo 'Preparing the databases'
  # The checks inside use the same programs as the server, but other rights.
  local node="$ROOT/node/bin/node" cli="$dir/packages/db/src/cli.mjs"
  (cd / && runuser -u postgres -- env FLICKER_SETUP_URL="postgresql://postgres@$SOCKET/postgres" \
    "$node" "$cli" setup) || return 1
  if [ -f "$dir/infra/backup/src/cli.mjs" ]; then
    (cd / && runuser -u postgres -- env FLICKER_SUPERUSER_URL="postgresql://postgres@$SOCKET/postgres" \
      "$node" "$dir/infra/backup/src/cli.mjs" role) || return 1
  fi
  (cd / && runuser -u flicker-migrate -- env \
    FLICKER_CONTROL_OWNER_URL="postgresql://flicker_owner@$SOCKET/flicker_control" \
    FLICKER_DATA_OWNER_URL="postgresql://flicker_owner@$SOCKET/flicker_data" \
    "$node" "$cli" migrate)
}

# On an empty or restored server, so that it does not wait six hours for its first backup.
first_backup() {
  [ -f "$SETTINGS/backup.env" ] || return 0
  echo 'Making the first backup'
  systemctl reset-failed flicker-backup 2>/dev/null || true
  systemctl start flicker-backup ||
    echo 'But the first backup failed. Look at: journalctl -u flicker-backup -n 50' >&2
}

install_release() {
  local file=${1:-} sha=${2:-} option=${3:-} version previous dir
  [ -f "$file" ] && [[ "$sha" =~ ^[0-9a-f]{64}$ ]] || die 'Usage: flicker install FILE SHA256'
  [ -z "$option" ] || [ "$option" = without-backup ] || die 'The only option is without-backup'
  [ ! -e "$UNFINISHED" ] || die 'A restore was cut off on this server. Restore again first.'
  previous=$(running)
  check_release
  [ "$version" != "$previous" ] || die "$version is already running"
  unpack_release

  if [ -n "$previous" ] && [ -f "$SETTINGS/backup.env" ] && [ -z "$option" ]; then
    echo 'Backing up first'
    [ -f "$ROOT/current/infra/backup/src/cli.mjs" ] || die 'Backups are set up but the running release has none'
    # Several installs in a short time must not run into the limit on starts.
    systemctl reset-failed flicker-backup 2>/dev/null || true
    systemctl start flicker-backup || die 'The backup failed, so nothing was changed'
  fi

  prepare_databases || die 'The databases could not be prepared. The old release keeps running.'
  start_or_go_back
}

start_or_go_back() {
  echo "Starting $version"
  if start_release "$version"; then
    # What `rollback` returns to. The release that was running, not simply the next newest one.
    # Restoring with the release that runs changes nothing about that.
    [ -z "$previous" ] || [ "$previous" = "$version" ] || printf '%s' "$previous" >"$ROOT/previous"
    systemctl start flicker-tunnel 2>/dev/null || true
    remove_old
    echo "Running $version"
    [ -n "$previous" ] && [ -z "${restored:-}" ] || first_backup
    # Not a fault of the release, so it stays. But nobody can reach it yet.
    connected || die 'But the tunnel is not connected to Cloudflare. Look at: journalctl -u flicker-tunnel -n 50'
    return
  fi
  # Only after a restore: there is nothing else to go back to.
  [ "$version" != "$previous" ] || die "$version is not healthy. Look at: journalctl -u flicker-api -n 50"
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

sql() { (cd / && runuser -u postgres -- psql -XAtq -v ON_ERROR_STOP=1 -d "${2:-postgres}" -c "$1"); }

# There from before a restore renames anything until it worked or everything is back.
UNFINISHED=$SETTINGS/restore-unfinished
RESTORE_LOG=/var/log/flicker-restore.log
LOGINS="'flicker_owner','flicker_app','flicker_auth','flicker_admin','flicker_jobs','flicker_backup'"
SET_ASIDE='^flicker_(control|data)_before_[0-9]{14}$'

# The two databases in use, or those set aside. Fails if Postgres does not answer: that must never
# look like "there are none" (L-127).
names_in_use() { sql "SELECT datname FROM pg_database WHERE datname IN ('flicker_control', 'flicker_data') ORDER BY 1"; }
names_set_aside() { sql "SELECT datname FROM pg_database WHERE datname ~ '$SET_ASIDE' ORDER BY 1"; }

# One line for each: the name, then what the owner needs to know before typing it.
databases() {
  local names name about
  if [ "${1:-}" = old ]; then names=$(names_set_aside); else names=$(names_in_use); fi ||
    die 'Postgres does not answer'
  for name in $names; do
    case "$name" in
      flicker_control*) about="SELECT count(*) || ' restaurants' FROM tenants" ;;
      *) about="SELECT coalesce('last entry in the activity log ' || to_char(max(at) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC', 'nothing in the activity log') FROM activity_log" ;;
    esac
    about=$(sql "$about" "$name" 2>/dev/null) || about='cannot be read'
    echo "$name  $(sql "SELECT pg_size_pretty(pg_database_size('$name'))" || echo '?'), $about"
  done
}

restore() {
  local file=${1:-} sha=${2:-} archive=${3:-} name=${4:-} version dir previous key typed='' line
  local present node need free
  [ -f "$file" ] && [[ "$sha" =~ ^[0-9a-f]{64}$ ]] && [ -f "$archive" ] &&
    [[ "$name" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}Z$ ]] ||
    die 'Usage: flicker restore FILE SHA256 BACKUPS NAME'
  IFS= read -r key || true
  [[ "$key" =~ ^AGE-[0-9A-Z-]{40,}$ ]] || die 'The first line is not a private backup key'
  while IFS= read -r line || [ -n "$line" ]; do typed+=" $line "; done

  # What the trap needs is not local. It runs with the exit code of whatever ended this.
  restored=$name put_back_names='' new_names='' stamp=$(date -u +%Y%m%d%H%M%S) stage=checking
  work=$(mktemp -d /var/tmp/flicker-restore.XXXXXX)
  # If the connection to the Mac breaks, it goes on to its end, and its words are in the log. tee
  # keeps writing there after the Mac stopped listening; without it, the next echo would end this.
  trap '' HUP PIPE
  exec > >(exec tee --output-error=warn "$RESTORE_LOG") 2>&1
  log_writer=$!
  trap 'after_restore $?; exec >&- 2>&-; wait "$log_writer"' EXIT

  previous=$(running)
  check_release
  # The running one stays as it is: the server may need it again.
  [ "$version" = "$previous" ] || unpack_release
  node="$ROOT/node/bin/node"
  tar -xf "$archive" -C "$work" --no-same-owner --no-same-permissions
  [ -d "$work/$name" ] || die "$name is not in the file"
  chown -R postgres: "$work"
  export FLICKER_BACKUP_PRIVATE_KEY=$key
  export FLICKER_RESTORE_URL="postgresql://postgres@$SOCKET/postgres"
  echo 'Checking the backup'
  (cd / && runuser -u postgres -- "$node" "$dir/infra/backup/src/cli.mjs" check "$work/$name") ||
    die 'This backup cannot be used. Nothing was changed.'

  present=$(names_in_use) || die 'Postgres does not answer. Nothing was changed.'
  for line in $present; do
    [[ "$typed" == *" $line "* ]] || die "$line exists and its name was not typed. Nothing was changed."
  done
  # The backup is compressed, and the old databases stay beside the new ones.
  need=$(($(du -sk "$work/$name" | cut -f1) * 10 + 1000000))
  free=$(df --output=avail /var/lib/postgresql | tail -1)
  [ "$free" -gt "$need" ] || die "Not enough disk: about $((need / 1000)) MB must be free. Nothing was changed."

  # After a restore that was cut off they are closed, and must stay so if this one fails too.
  logins_open=$(sql "SELECT coalesce(bool_and(rolcanlogin), true) FROM pg_roles WHERE rolname IN ($LOGINS)")
  [ ! -e "$UNFINISHED" ] || logins_open=f
  for line in flicker_control flicker_data; do
    if [[ " $(echo $present) " == *" $line "* ]]; then put_back_names+=" $line"; else new_names+=" $line"; fi
  done
  echo 'Stopping the server'
  touch "$UNFINISHED"
  sync "$UNFINISHED" "$SETTINGS"
  stage=changing had_release=$previous
  systemctl stop flicker-backup.timer flicker-deleted.timer flicker-backup flicker-deleted flicker-api
  for line in $put_back_names; do
    sql "ALTER DATABASE $line RENAME TO ${line}_before_$stamp"
  done
  echo 'Restoring'
  (cd / && runuser -u postgres -- "$node" "$dir/infra/backup/src/cli.mjs" restore "$work/$name") ||
    die 'The restore did not work.'
  unset FLICKER_BACKUP_PRIVATE_KEY key
  prepare_databases || die 'The restored databases could not be prepared.'

  # From here tills may send what they saved, so there is no way back to the old databases.
  stage=done
  rm -f "$UNFINISHED"
  systemctl start flicker-backup.timer flicker-deleted.timer
  start_or_go_back
}

# After an out-of-memory kill Postgres restarts by itself and refuses everybody for some seconds.
wait_for_postgres() {
  local tries
  for tries in $(seq 60); do
    ! sql 'SELECT 1' >/dev/null 2>&1 || return 0
    [ "$tries" = 60 ] || sleep 1
  done
  return 1
}

# Goes by what is there, not by how far the restore got, so it can be tried again.
put_back() {
  local name old there
  for name in $new_names; do
    sql "DROP DATABASE IF EXISTS $name WITH (FORCE)" || return 1
  done
  for name in $put_back_names; do
    old="${name}_before_$stamp"
    there=$(sql "SELECT count(*) FROM pg_database WHERE datname = '$old'") || return 1
    # Only while the old one is surely there. If it is not, it was never renamed, or is back.
    if [ "$there" = 1 ]; then
      sql "DROP DATABASE IF EXISTS $name WITH (FORCE)" || return 1
      sql "ALTER DATABASE $old RENAME TO $name" || return 1
    fi
  done
}

let_in() {
  sql "DO \$\$ DECLARE r name; BEGIN FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ($LOGINS)
       LOOP EXECUTE format('ALTER ROLE %I LOGIN', r); END LOOP; END \$\$"
}

# Whatever ended the restore, with its exit code. The last line says which data is in use.
after_restore() {
  local code=$1 tries name kept='' result='It runs.'
  set +e
  rm -rf "$work"
  if [ "$stage" = done ]; then
    for name in $put_back_names; do kept+=" ${name}_before_$stamp"; done
    [ "$code" = 0 ] || result='But it is not all well: see the line before this one.'
    echo "The data in use is the backup $restored. $result${kept:+ The data from before is kept as$kept}"
    return
  fi
  [ "$stage" = changing ] || return
  # Nothing has written to the new databases yet, so they may go.
  echo 'Putting everything back as it was'
  systemctl start postgresql@16-main
  for tries in 1 2 3; do
    wait_for_postgres && put_back && { [ "$logins_open" != t ] || let_in; } && break
    [ "$tries" != 3 ] || {
      echo "That failed. The server stays closed. Nothing is lost: what was in use is kept with _before_$stamp in its name."
      return
    }
    sleep 2
  done
  if [ "$logins_open" != t ]; then
    echo 'An earlier restore was cut off here, so the server stays closed. Restore again.'
    return
  fi
  rm -f "$UNFINISHED"
  systemctl start flicker-backup.timer flicker-deleted.timer
  if [ -z "$had_release" ]; then
    echo 'Done. The server is empty, as before.'
  elif systemctl start flicker-api && healthy; then
    echo 'Done. It runs with the old databases again.'
  else
    echo 'The old databases are back, but the server is not healthy.'
  fi
}

# While a restore is unfinished, what it set aside may be the only whole copy.
restore_finished() {
  [ ! -e "$UNFINISHED" ] &&
    [ "$(sql "SELECT (SELECT count(*) FROM pg_database WHERE datname IN ('flicker_control', 'flicker_data')) = 2
                 AND (SELECT coalesce(bool_and(rolcanlogin), false) FROM pg_roles WHERE rolname IN ($LOGINS))")" = t ]
}

drop_old() {
  local present name names=''
  while IFS= read -r name || [ -n "$name" ]; do [ -z "$name" ] || names+=" $name"; done
  [ -n "$names" ] || die 'No name was given'
  present=" $(echo $(names_set_aside)) "
  restore_finished ||
    die 'The last restore is not finished, so these may be the only whole copy. Nothing was dropped. Restore again first.'
  # All are checked before the first is dropped.
  for name in $names; do
    [[ "$name" =~ $SET_ASIDE && "$present" == *" $name "* ]] || die "$name is not a set-aside database. Nothing was dropped."
  done
  for name in $names; do
    sql "DROP DATABASE $name"
    echo "Dropped $name"
  done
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

# After a run that worked to the end, the copy to the bucket included.
when() {
  local at
  at=$(stat -c %Y "/var/lib/flicker-status/$1" 2>/dev/null || echo 0)
  if [ "$at" = 0 ]; then echo never; else date -u -d "@$at" '+%a %F %T UTC'; fi
}

JOURNAL=/var/log/journal
JOURNAL_CONF=/etc/systemd/journald.conf.d/zz-flicker.conf
GB=$((1024 * 1024 * 1024))

journal_used() { du -s -B1 "$JOURNAL" | cut -f1; }
journal_limit() { sed -n "s/^$1=//p" "$JOURNAL_CONF" | numfmt --from=iec; }

# The API sets off an alarm when the file this touches gets old. So it also notices a check that no
# longer runs. It goes off before the oldest lines are lost, with time to make the disk bigger.
check_logs() {
  local used free room most keep
  used=$(journal_used)
  free=$(df --output=avail -B1 "$JOURNAL" | tail -1)
  most=$(journal_limit SystemMaxUse)
  keep=$(journal_limit SystemKeepFree)
  # journald stops growing on a full disk, but gives nothing back. The database must go on, so in
  # the last 2 GB the oldest logs go first. The alarm rang long before.
  if [ "$free" -lt $((2 * GB)) ]; then
    room=$((used - 2 * GB + free))
    [ "$room" -gt 0 ] || room=1
    journalctl -q --rotate --vacuum-size="$room" || true
  fi
  room=$((most - used))
  [ $((free - keep)) -ge "$room" ] || room=$((free - keep))
  # Nearly at its limit, journald deletes 64 MB at a time. So this stays on until there is room.
  [ "$room" -ge $((GB / 2)) ] ||
    die 'The logs are close to their limit, so the oldest go before 180 days. See docs/LAUNCH.md, "If the logs run out of room"'
  touch -c /var/lib/flicker-status/logs
}

logs_since() { journalctl -q -o short-iso --no-pager -n +1 | cut -d' ' -f1 || true; }

status() {
  echo "Release: $(running)"
  for unit in flicker-api flicker-tunnel postgresql@16-main flicker-backup.timer flicker-deleted.timer flicker-logs.timer; do
    echo "$unit: $(systemctl is-active "$unit" || true)"
  done
  echo "Tunnel: $(curl -s -m 2 "$TUNNEL" || echo 'no answer')"
  echo "Last good backup: $(when backup)"
  echo "Last good list of deleted customers: $(when deleted)"
  echo "Backup alarm: $(curl -s -m 5 "$HEALTH/backups" || echo 'no answer')"
  echo "Last backup: $(systemctl show -p ExecMainExitTimestamp --value flicker-backup) ($(systemctl show -p Result --value flicker-backup))"
  echo "Last list of deleted customers: $(systemctl show -p ExecMainExitTimestamp --value flicker-deleted) ($(systemctl show -p Result --value flicker-deleted))"
  echo "Logs: since $(logs_since), $(journal_used | numfmt --to=iec) of $(journal_limit SystemMaxUse | numfmt --to=iec) used"
  echo "Last check that the logs have room: $(when logs)"
  echo "Logs alarm: $(curl -s -m 5 "$HEALTH/logs" || echo 'no answer')"
  echo "Health: $(curl -s -m 5 "$HEALTH" || echo 'no answer')"
  [ ! -f "$RESTORE_LOG" ] || echo "Last restore, $(date -u -r "$RESTORE_LOG" '+%F %T UTC'): $(tail -2 "$RESTORE_LOG" | paste -sd ' ')"
  names_set_aside | sed 's/^/Set aside by a restore: /' || true
  df -h --output=avail / | tail -1 | sed 's/^ */Free disk: /'
  free -m | awk '/^Mem/{print "Free memory: " $7 " MB"}'
}

[ "$(id -u)" = 0 ] || die 'Run this with sudo'
case "${1:-}" in
  settings) lock; save_settings ;;
  install) lock; install_release "${2:-}" "${3:-}" "${4:-}" ;;
  rollback) lock; rollback ;;
  restore) lock; restore "${2:-}" "${3:-}" "${4:-}" "${5:-}" ;;
  databases) databases "${2:-}" ;;
  drop-old) lock; drop_old ;;
  superadmin) lock; superadmin ;;
  check-logs) check_logs ;;
  status) status ;;
  *) die 'Usage: flicker settings | install FILE SHA256 | rollback | restore | databases [old] | drop-old | superadmin | check-logs | status' ;;
esac
