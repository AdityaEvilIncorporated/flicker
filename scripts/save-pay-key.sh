#!/bin/sh
# Saves Razorpay's secret from the clipboard, only after Razorpay has accepted it. Run it in the repo
# on the Mac. It waits, so that these commands are not still on the clipboard when it reads it.
# Nothing secret is ever shown, and nothing at Razorpay is changed.
#   sh scripts/save-pay-key.sh        the test secret, for docs/TRY-PAYMENTS.md
#   sh scripts/save-pay-key.sh live   the real values, for docs/REAL-PAYMENTS.md. Takes no money.
set -eu
mode=${1:-test}
case $mode in
  test) item=flicker/razorpay-test-secret-2 ;;
  live) item=flicker/razorpay-live-secret ;;
  *) echo 'Use: save-pay-key.sh, or save-pay-key.sh live' >&2; exit 2 ;;
esac
id_item=flicker/razorpay-$mode-id
# Code 4: the vault was read and has no such item. Any other failure stops here.
saved() {
  code=0
  value=$(sh scripts/secret.sh get "$1" 2>/dev/null) || code=$?
  [ "$code" = 0 ] || [ "$code" = 4 ] || { echo 'The vault did not answer. Run flicker-unlock first.' >&2; exit 1; }
  [ "$code" = 0 ]
}
new_id=no
if saved "$id_item"; then
  id=$value
elif [ "$mode" = live ]; then
  printf 'Paste the Public key from Razorpay (it starts with rzp_live_) and press Enter: '
  read -r id
  new_id=yes
else
  echo "not in the vault: $id_item" >&2
  exit 1
fi
case $id in
  *[!A-Za-z0-9_]*) echo 'That is not a key, so nothing was saved' >&2; exit 1 ;;
  "rzp_${mode}_"?*) ;;
  *) echo "$id_item is not a $mode key, so nothing was saved" >&2; exit 1 ;;
esac
if saved "$item"; then
  echo "already saved: $item"
else
  printf 'Copy the secret in Razorpay now, then come back here and press Enter. '
  read -r _
  # Whatever happens next, the secret does not stay on the clipboard.
  trap 'pbcopy </dev/null' EXIT
  key=$(pbpaste | tr -d '[:space:]')
  case $key in
    '' | *[!A-Za-z0-9]*) echo 'That is not a secret, so nothing was saved. Copy it and start again.' >&2; exit 1 ;;
  esac
  # Through stdin, so that it is in no argument list. This only reads.
  status=$(printf 'user = "%s:%s"\n' "$id" "$key" |
    curl -s -o /dev/null -w '%{http_code}' -m 20 -K - 'https://api.razorpay.com/v1/orders?count=1') || true
  if [ "$status" != 200 ]; then
    echo "Razorpay did not accept it (answer $status), so nothing was saved." >&2
    exit 1
  fi
  [ "$new_id" = no ] || printf %s "$id" | sh scripts/secret.sh put "$id_item"
  printf %s "$key" | sh scripts/secret.sh put "$item"
  echo 'Razorpay accepts it.'
fi
[ "$mode" = live ] || exit 0
saved flicker/razorpay-live-webhook || sh scripts/secret.sh new flicker/razorpay-live-webhook
saved flicker/razorpay-live-webhook
printf %s "$value" | pbcopy
trap 'pbcopy </dev/null' EXIT
echo 'The webhook secret is on the clipboard now. Paste it at Razorpay into "Secret" of the new webhook.'
printf 'Press Enter here once the webhook is made. That empties the clipboard. '
read -r _
echo 'All three values are saved. No money can be taken yet.'
