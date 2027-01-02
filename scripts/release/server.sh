#!/bin/bash
# The real server, from the owner's Mac. Every command that changes it asks first, but for
# installing a released tag, which the owner has allowed.
#   server.sh setup      prepare an empty server, or bring its setup up to date
#   server.sh settings   send the settings from the password vault
#   server.sh install    build this commit and install it
#   server.sh install v1.2.0   the same without asking, for a tag that is on main
#   server.sh rollback   go back to the release before
#   server.sh restore    list the backups in the bucket
#   server.sh restore BACKUP   put that backup in place, and set aside what is there now
#   server.sh drop-old   drop the databases that a restore has set aside
#   server.sh superadmin make yourself superadmin of the admin panel
#   server.sh status     what is running
#   server.sh incident FROM [TO]   after a security incident: save the logs and draft the report. In
#                        India time, such as: 2026-12-30 01:00. Changes nothing. See docs/INCIDENT.md
#   server.sh incident read FILE   unpack saved logs, into a pipe
# Needs FLICKER_PROJECT, and gcloud signed in to Flicker's own Google account.
set -euo pipefail

started_in=$PWD
cd "$(dirname "$0")/../.."
: "${FLICKER_PROJECT:?Set FLICKER_PROJECT to the Google Cloud project id}"
ZONE=asia-south1-a

on_server() {
  gcloud compute ssh flicker --project "$FLICKER_PROJECT" --zone "$ZONE" --tunnel-through-iap \
    --quiet --command "$1"
}
send() {
  gcloud compute scp --project "$FLICKER_PROJECT" --zone "$ZONE" --tunnel-through-iap --quiet \
    --recurse "$1" "flicker:$2"
}
confirm() {
  [ -t 0 ] || { echo 'Only the owner runs this, by hand' >&2; exit 1; }
  local answer
  read -r -p "$1 Type \"go live\" to continue: " answer
  [ "$answer" = 'go live' ] || { echo 'Nothing was changed'; exit 1; }
}

# Builds this commit. Sets `file` and `sha`.
build() {
  local made
  made=$(node scripts/release/pack.mjs)
  file=$(printf '%s\n' "$made" | sed -n 1p)
  sha=$(printf '%s\n' "$made" | sed -n 2p)
  [[ "$sha" =~ ^[0-9a-f]{64}$ ]] || { echo 'The release was not built' >&2; exit 1; }
}
# Shows databases, one a line, and asks for the name of each. Sets `typed`, or stops.
type_names() {
  local name answer
  typed=''
  printf '%s\n' "$1" | sed 's/^/  /'
  for name in $(printf '%s\n' "$1" | cut -d' ' -f1); do
    read -r -p "$2 $name? Type its name: " answer
    [ "$answer" = "$name" ] || { echo 'Nothing was changed'; exit 1; }
    typed="$typed$name"$'\n'
  done
}

# A secret that may be missing: nothing when it is not in the vault. Any other failure stops, or a vault
# that does not answer would turn online payment off.
optional() {
  local value code=0
  value=$(sh scripts/secret.sh get "$1" 2>/dev/null) || code=$?
  case $code in
    0) printf '%s' "$value" ;;
    4) ;;
    *) echo "$1 could not be read from the vault, so nothing was sent." >&2; return 1 ;;
  esac
}
# Prints the settings. Only ever goes into a pipe, never to the screen or a file.
settings() {
  local base auth key sender tunnel backup pay_id pay_key pay_hook
  [ -n "${SITE_NAME:-}" ] || { echo 'SITE_NAME is not set' >&2; return 1; }
  # One at a time, so that a missing one stops here and nothing is sent.
  base=$(sh scripts/secret.sh get flicker/web-address) || return 1
  auth=$(sh scripts/secret.sh get flicker/auth) || return 1
  key=$(sh scripts/secret.sh get flicker/brevo-key) || return 1
  sender=$(sh scripts/secret.sh get flicker/brevo-sender) || return 1
  tunnel=$(sh scripts/secret.sh get flicker/tunnel) || return 1
  backup=$(sh scripts/secret.sh get flicker/backup-public-key) || return 1
  # Real keys only: the server does not start with test keys. All three or none.
  pay_id=$(optional flicker/razorpay-live-id) || return 1
  pay_key=$(optional flicker/razorpay-live-secret) || return 1
  pay_hook=$(optional flicker/razorpay-live-webhook) || return 1
  if [ -z "$pay_id$pay_key$pay_hook" ]; then
    echo 'No Razorpay keys in the vault, so nobody can pay online.' >&2
  elif [ -z "$pay_id" ] || [ -z "$pay_key" ] || [ -z "$pay_hook" ]; then
    echo 'Only some of the three Razorpay values are in the vault, so nothing was sent.' >&2
    return 1
  fi
  [ -z "$pay_id" ] || [[ "$pay_id" == rzp_live_* ]] || {
    echo 'flicker/razorpay-live-id in the vault is not a live key, so nothing was sent.' >&2
    return 1
  }
  # All six or none. They are made and saved as docs/WHATSAPP.md says.
  local name key_name value wa='' wa_missing=''
  for name in business-id number-id token app-secret verify guest-key; do
    value=$(optional "flicker/whatsapp-$name") || return 1
    if [ -z "$value" ]; then
      wa_missing+=" flicker/whatsapp-$name"
    else
      key_name=$(printf '%s' "$name" | tr 'a-z-' 'A-Z_')
      [ "$name" != verify ] || key_name=VERIFY_TOKEN
      wa+="WHATSAPP_$key_name=$value"$'\n'
    fi
  done
  if [ -n "$wa" ] && [ -n "$wa_missing" ]; then
    echo "Not in the vault, so nothing was sent:$wa_missing" >&2
    return 1
  fi
  # The four addresses are made from it, so a wrong one must stop here.
  [[ "$base" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || {
    echo 'flicker/web-address in the vault must be only the name, such as example.com: small letters, no https:// and no slash' >&2
    return 1
  }
  echo "FLICKER_AUTH_SECRET=$auth"
  echo "FLICKER_AUTH_BASE_URL=https://app.$base"
  echo "FLICKER_ALLOWED_ORIGINS=https://$base,https://app.$base,https://order.$base,https://admin.$base"
  echo "BREVO_API_KEY=$key"
  echo "BREVO_SENDER_EMAIL=$sender"
  echo "BREVO_SENDER_NAME=$SITE_NAME"
  if [ -n "$pay_id" ]; then
    echo "RAZORPAY_KEY_ID=$pay_id"
    echo "RAZORPAY_KEY_SECRET=$pay_key"
    echo "RAZORPAY_WEBHOOK_SECRET=$pay_hook"
  fi
  if [ -n "$wa" ]; then
    printf '%s' "$wa"
    echo "WHATSAPP_LINKS=https://order.$base"
  fi
  echo "TUNNEL_TOKEN=$tunnel"
  echo "FLICKER_BACKUP_BUCKET=$FLICKER_PROJECT-backup"
  echo "FLICKER_BACKUP_PUBLIC_KEY=$backup"
}

# The last words after "Settings saved", so that missing payment keys are not overlooked.
about_payments() {
  if [[ "$1" == *RAZORPAY_KEY_ID=* ]]; then
    echo 'With the Razorpay keys.'
  else
    echo 'ATTENTION: WITHOUT the Razorpay keys, so nobody can pay online.' >&2
  fi
}

about_whatsapp() {
  if [[ "$1" == *WHATSAPP_TOKEN=* ]]; then
    echo 'With the WhatsApp values.'
  else
    echo 'Without the WhatsApp values, so no message goes out by itself.'
  fi
}

case "${1:-}" in
  setup)
    confirm "This prepares the real server with the files of $(git log -1 --format='%h, %cs')."
    on_server 'rm -rf ~/flicker-setup'
    send infra/server '~/flicker-setup'
    on_server 'sudo bash ~/flicker-setup/setup.sh && rm -rf ~/flicker-setup'
    ;;
  settings)
    confirm "This replaces the settings on the real server, with the script of $(git log -1 --format='%h, %cs')."
    # Read them all first: a missing one must stop here, not leave half of them on the server.
    all=$(set -e; settings)
    printf '%s\n' "$all" | on_server 'sudo flicker settings'
    about_payments "$all"
    about_whatsapp "$all"
    ;;
  install)
    option=${2:-}
    if [[ "$option" == v* ]]; then
      node scripts/release/released.mjs "$option"
      option=''
    else
      [ -z "$option" ] || [ "$option" = without-backup ] || { echo 'Give a tag such as v1.2.0, or without-backup' >&2; exit 2; }
      confirm "This installs $(git log -1 --format='%h %s') on the real server. Do it outside meal hours."
    fi
    build
    send "$file" '~/flicker-release.tar.gz'
    on_server "sudo flicker install ~/flicker-release.tar.gz $sha $option; code=\$?; rm -f ~/flicker-release.tar.gz; exit \$code"
    ;;
  rollback)
    confirm 'This goes back to the release before.'
    on_server 'sudo flicker rollback'
    ;;
  restore)
    bucket="gs://$FLICKER_PROJECT-backup"
    if [ -z "${2:-}" ]; then
      echo 'The newest backups. The times are UTC, 5:30 behind India:'
      gcloud storage ls --project "$FLICKER_PROJECT" "$bucket/" | sed -n 's|^gs://[^/]*/\(2[^/]*Z\)/$|\1|p' | sort | tail -12
      echo 'Put one in place with: server.sh restore <one of these>'
      exit
    fi
    [[ "$2" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}Z$ ]] || { echo 'That is not the name of a backup' >&2; exit 2; }
    confirm "This puts the backup $2 on the real server, in place of what is there now."
    # A missing key must stop here, before anything is fetched or changed.
    key=$(sh scripts/secret.sh get flicker/backup-private-key)
    now=$(on_server 'sudo flicker databases' </dev/null)
    typed=''
    if [ -n "$now" ]; then
      echo 'On the server now. They are kept, under another name:'
      type_names "$now" 'Set aside'
    else
      echo 'The server has no databases yet'
    fi
    build
    # Still encrypted, here and on the way.
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    # The lists last, so that they are newer than the backup.
    gcloud storage cp --project "$FLICKER_PROJECT" -r "$bucket/$2" "$work/"
    gcloud storage cp --project "$FLICKER_PROJECT" -r "$bucket/deleted" "$work/"
    COPYFILE_DISABLE=1 tar -cf "$work/flicker-backups.tar" -C "$work" "$2" deleted
    send "$file" '~/flicker-release.tar.gz'
    send "$work/flicker-backups.tar" '~/flicker-backups.tar'
    printf '%s\n%s' "$key" "$typed" | on_server "sudo flicker restore ~/flicker-release.tar.gz $sha ~/flicker-backups.tar $2; code=\$?; rm -f ~/flicker-release.tar.gz ~/flicker-backups.tar; exit \$code"
    ;;
  drop-old)
    confirm 'This drops databases that a restore has set aside. They cannot come back.'
    old=$(on_server 'sudo flicker databases old' </dev/null)
    [ -n "$old" ] || { echo 'There are none'; exit; }
    type_names "$old" 'Drop'
    printf '%s' "$typed" | on_server 'sudo flicker drop-old'
    ;;
  superadmin)
    confirm 'This gives someone every right in the admin panel.'
    read -r -p 'Their email address: ' email
    read -r -p 'Their name: ' name
    printf '%s\n%s\n' "$email" "$name" | on_server 'sudo flicker superadmin'
    ;;
  status) on_server 'sudo flicker status' ;;
  incident) FLICKER_FROM=$started_in exec node scripts/release/incident.mjs "${@:2}" ;;
  *)
    echo 'Usage: server.sh setup | settings | install | rollback | restore [BACKUP] | drop-old | superadmin | status | incident' >&2
    exit 2
    ;;
esac
