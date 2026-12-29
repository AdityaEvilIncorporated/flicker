#!/bin/bash
# The real server, from the owner's Mac. Every command that changes it asks first.
#   server.sh setup      prepare an empty server, or bring its setup up to date
#   server.sh settings   send the settings from the password vault
#   server.sh install    build this commit and install it
#   server.sh rollback   go back to the release before
#   server.sh superadmin make yourself superadmin of the admin panel
#   server.sh status     what is running
# Needs FLICKER_PROJECT, and gcloud signed in to Flicker's own Google account.
set -euo pipefail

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

# Prints the settings. Only ever goes into a pipe, never to the screen or a file.
settings() {
  local base auth key sender tunnel backup
  [ -n "${SITE_NAME:-}" ] || { echo 'SITE_NAME is not set' >&2; return 1; }
  # One at a time, so that a missing one stops here and nothing is sent.
  base=$(sh scripts/secret.sh get flicker/web-address) || return 1
  auth=$(sh scripts/secret.sh get flicker/auth) || return 1
  key=$(sh scripts/secret.sh get flicker/brevo-key) || return 1
  sender=$(sh scripts/secret.sh get flicker/brevo-sender) || return 1
  tunnel=$(sh scripts/secret.sh get flicker/tunnel) || return 1
  backup=$(sh scripts/secret.sh get flicker/backup-public-key) || return 1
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
  echo "TUNNEL_TOKEN=$tunnel"
  echo "FLICKER_BACKUP_BUCKET=$FLICKER_PROJECT-backup"
  echo "FLICKER_BACKUP_PUBLIC_KEY=$backup"
}

case "${1:-}" in
  setup)
    confirm 'This prepares the real server.'
    on_server 'rm -rf ~/flicker-setup'
    send infra/server '~/flicker-setup'
    on_server 'sudo bash ~/flicker-setup/setup.sh && rm -rf ~/flicker-setup'
    ;;
  settings)
    confirm 'This replaces the settings on the real server.'
    # Read them all first: a missing one must stop here, not leave half of them on the server.
    all=$(set -e; settings)
    printf '%s\n' "$all" | on_server 'sudo flicker settings'
    ;;
  install)
    option=${2:-}
    [ -z "$option" ] || [ "$option" = without-backup ] || { echo 'The only option is without-backup' >&2; exit 2; }
    confirm "This installs $(git log -1 --format='%h %s') on the real server. Do it outside meal hours."
    made=$(node scripts/release/pack.mjs)
    file=$(printf '%s\n' "$made" | sed -n 1p)
    sha=$(printf '%s\n' "$made" | sed -n 2p)
    [[ "$sha" =~ ^[0-9a-f]{64}$ ]] || { echo 'The release was not built' >&2; exit 1; }
    send "$file" '~/flicker-release.tar.gz'
    on_server "sudo flicker install ~/flicker-release.tar.gz $sha $option; code=\$?; rm -f ~/flicker-release.tar.gz; exit \$code"
    ;;
  rollback)
    confirm 'This goes back to the release before.'
    on_server 'sudo flicker rollback'
    ;;
  superadmin)
    confirm 'This gives someone every right in the admin panel.'
    read -r -p 'Their email address: ' email
    read -r -p 'Their name: ' name
    printf '%s\n%s\n' "$email" "$name" | on_server 'sudo flicker superadmin'
    ;;
  status) on_server 'sudo flicker status' ;;
  *)
    echo 'Usage: server.sh setup | settings | install | rollback | superadmin | status' >&2
    exit 2
    ;;
esac
