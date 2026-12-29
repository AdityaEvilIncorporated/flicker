#!/bin/bash
# Turns an empty Ubuntu 24.04 server into one that can run a release. Safe to run again.
# Usage, on the server: sudo bash setup.sh. No secret is needed or made here.
set -euo pipefail

NODE_VERSION=24.24.0
NODE_SHA256=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17
CLOUDFLARED_VERSION=2026.12.2
CLOUDFLARED_SHA256=a260a36f2ca67f64f71c8cdfda0e1c7a5c8bc32c6da0bb186f4a3e4481a11ac9

[ "$(id -u)" = 0 ] || { echo 'Run this with sudo' >&2; exit 1; }
# shellcheck source=/dev/null
. /etc/os-release
[ "$ID $VERSION_ID $(dpkg --print-architecture)" = 'ubuntu 24.04 amd64' ] || {
  echo 'This needs Ubuntu 24.04 on amd64' >&2
  exit 1
}
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

fetch() { # address, sha256, file
  curl -fsSL --retry 3 -o "$3" "$1"
  echo "$2  $3" | sha256sum --check --quiet
}

# The API restarts together with the database. So the database only does when a changed setting needs
# it, and otherwise reads its settings while it runs.
update_database() {
  local before after wrong
  ask() { (cd / && runuser -u postgres -- psql -XAtqc "$1"); }
  systemctl start postgresql@16-main
  # A reload keeps the old rules when the new ones are wrong, and says so only in the log.
  wrong=$(ask "SELECT 'pg_hba.conf, line ' || line_number || ': ' || error FROM pg_hba_file_rules WHERE error IS NOT NULL
               UNION ALL SELECT 'pg_ident.conf, line ' || line_number || ': ' || error FROM pg_ident_file_mappings WHERE error IS NOT NULL")
  if [ -n "$wrong" ]; then
    echo "$wrong" >&2
    echo 'Setup stopped. The database goes on with its old rules, but would not start again with this file. Correct it and run setup again.' >&2
    exit 1
  fi
  before=$(ask 'SELECT pg_conf_load_time()')
  after=$before
  systemctl reload postgresql@16-main
  for _ in $(seq 10); do
    [ "$after" = "$before" ] || break
    sleep 1
    after=$(ask 'SELECT pg_conf_load_time()')
  done
  # Not read at all: a restart says why.
  if [ "$after" = "$before" ] ||
    [ "$(ask 'SELECT count(*) FROM pg_settings WHERE pending_restart')" != 0 ]; then
    systemctl restart postgresql@16-main
  fi
}

# The API stops together with the database, and does not come back by itself when a setup repairs it.
start_api() {
  [ -e /opt/flicker/current ] && [ -f /etc/flicker/api.env ] || return 0
  if [ -e /etc/flicker/restore-unfinished ]; then
    echo 'Setup is done, but a restore was cut off on this server, so the API was not started. Restore again.' >&2
    return 1
  fi
  ! systemctl is-active -q flicker-api || return 0
  echo 'The API was stopped. Starting it'
  systemctl reset-failed flicker-api 2>/dev/null || true
  systemctl start flicker-api || true
  for _ in $(seq 30); do
    sleep 1
    ! curl -fs -o /dev/null -m 5 http://127.0.0.1:3000/api/health || return 0
  done
  echo 'Setup is done, but the API does not run. Look at: journalctl -u flicker-api -n 50' >&2
  return 1
}

echo '1 of 6: system packages'
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q postgresql-16 unattended-upgrades curl ca-certificates xz-utils

echo '2 of 6: Node and the tunnel program'
if [ ! -x "/opt/flicker/node-$NODE_VERSION/bin/node" ]; then
  fetch "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz" \
    "$NODE_SHA256" "$tmp/node.tar.xz"
  rm -rf "/opt/flicker/node-$NODE_VERSION.part"
  mkdir -p "/opt/flicker/node-$NODE_VERSION.part"
  tar -xJf "$tmp/node.tar.xz" --strip-components=1 --no-same-owner \
    -C "/opt/flicker/node-$NODE_VERSION.part"
  mv "/opt/flicker/node-$NODE_VERSION.part" "/opt/flicker/node-$NODE_VERSION"
fi
ln -sfn "/opt/flicker/node-$NODE_VERSION" /opt/flicker/node
if [ "$(dpkg-query -W -f '${Version}' cloudflared 2>/dev/null || true)" != "$CLOUDFLARED_VERSION" ]; then
  fetch "https://github.com/cloudflare/cloudflared/releases/download/$CLOUDFLARED_VERSION/cloudflared-linux-amd64.deb" \
    "$CLOUDFLARED_SHA256" "$tmp/cloudflared.deb"
  dpkg -i "$tmp/cloudflared.deb" >/dev/null
fi

echo '3 of 6: users and folders'
# flicker runs the server. flicker-migrate changes the tables, only while a release is installed.
# flicker-backup reads everything and changes nothing.
for user in flicker flicker-migrate flicker-backup; do
  id "$user" >/dev/null 2>&1 ||
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$user"
done
install -d -m 755 /opt/flicker /opt/flicker/releases
install -d -m 700 /etc/flicker
# When the last good backup and list of deleted customers were made, and when the logs last had room
# enough: the time of an empty file. The API may read the times. A new file says 1970, so "never" is not taken for "just now".
install -d -m 755 /var/lib/flicker-status
for name in backup deleted; do
  if [ ! -e "/var/lib/flicker-status/$name" ]; then
    touch -d @0 "/var/lib/flicker-status/$name"
    chown flicker-backup: "/var/lib/flicker-status/$name"
    chmod 644 "/var/lib/flicker-status/$name"
  fi
done
if [ ! -e /var/lib/flicker-status/logs ]; then
  install -m 644 /dev/null /var/lib/flicker-status/logs
  touch -d @0 /var/lib/flicker-status/logs
fi

echo '4 of 6: memory'
# The smallest server has 1 GB. Without this, a busy minute can stop the database.
if [ -z "${FLICKER_NO_SWAP:-}" ] && ! swapon --show=NAME --noheadings | grep -qx /swapfile; then
  rm -f /swapfile
  fallocate -l 1G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile >/dev/null
  swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

echo '5 of 6: database'
conf=/etc/postgresql/16/main
install -m 644 "$here/postgres.conf" "$conf/conf.d/flicker.conf"
install -m 640 -o postgres -g postgres "$here/pg_hba.conf" "$conf/pg_hba.conf"
install -m 640 -o postgres -g postgres "$here/pg_ident.conf" "$conf/pg_ident.conf"

# How the last backup runs ended, one line each. The backup service writes it, the API reads it.
if [ ! -e /var/lib/flicker-status/runs ]; then
  install -m 644 -o flicker-backup -g flicker-backup /dev/null /var/lib/flicker-status/runs
fi

echo '6 of 6: services'
install -m 755 "$here/flicker.sh" /usr/local/sbin/flicker
install -m 644 "$here"/systemd/flicker-*.service "$here"/systemd/flicker-*.timer /etc/systemd/system/
install -d /etc/systemd/journald.conf.d
# The last file by name wins, and Ubuntu brings a syslog.conf. The old name is from before T-075.
install -m 644 "$here/journald.conf" /etc/systemd/journald.conf.d/zz-flicker.conf
rm -f /etc/systemd/journald.conf.d/flicker.conf
if [ -d /run/systemd/system ]; then
  systemctl daemon-reload
  systemctl restart systemd-journald
  journalctl --flush
  # Would write the same lines a second time.
  for unit in syslog.socket rsyslog.service; do
    ! systemctl cat "$unit" >/dev/null 2>&1 || systemctl disable -q --now "$unit"
  done
  update_database
  systemctl enable -q flicker-api flicker-tunnel
  systemctl enable -q --now flicker-backup.timer flicker-deleted.timer flicker-logs.timer
  systemctl start flicker-logs || echo 'The logs do not have room for 180 days. See: flicker status' >&2
  start_api
else
  pg_ctlcluster 16 main restart
fi
echo 'Ready. Next: send the settings, then install a release.'
