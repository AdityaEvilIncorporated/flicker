#!/bin/sh
# Saves Razorpay's test secret from the clipboard, only after Razorpay has accepted it. Run it in the
# repo on the Mac. It waits, so that these commands are not still on the clipboard when it reads it.
# The secret is never shown. A real key is refused.
set -eu
id=$(sh scripts/secret.sh get flicker/razorpay-test-id)
case $id in
  rzp_test_*) ;;
  *) echo 'flicker/razorpay-test-id is not a test key, so nothing was saved' >&2; exit 1 ;;
esac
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
printf %s "$key" | sh scripts/secret.sh put flicker/razorpay-test-secret-2
echo 'Razorpay accepts it. The clipboard is emptied.'
