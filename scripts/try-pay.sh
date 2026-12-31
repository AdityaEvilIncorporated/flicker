#!/bin/sh
# Tries payments with Razorpay's test keys on this computer only: a throwaway database, made-up
# restaurants, no real money. Ctrl+C stops it and everything in it is gone.
# The keys come from the vault, go to the test server alone and are never shown.
set -eu
cd "$(dirname "$0")/.."
id=$(sh scripts/secret.sh get flicker/razorpay-test-id)
# The item without the 2 holds a wrong text.
key=$(sh scripts/secret.sh get flicker/razorpay-test-secret-2)
case $id in
  rzp_test_*) ;;
  *) echo "flicker/razorpay-test-id is not a test key, so nothing was started" >&2; exit 1 ;;
esac
status=$(printf 'user = "%s:%s"\n' "$id" "$key" |
  curl -s -o /dev/null -w '%{http_code}' -m 20 -K - 'https://api.razorpay.com/v1/orders?count=1') || true
if [ "$status" != 200 ]; then
  echo "Razorpay does not accept the test keys (answer $status), so nothing was started" >&2
  exit 1
fi
echo "Building the two sites, about a minute"
pnpm --filter @flicker/web build >/dev/null
pnpm --filter @flicker/admin build >/dev/null
trap 'kill 0' EXIT
trap 'exit 0' INT TERM
RAZORPAY_KEY_ID=$id RAZORPAY_KEY_SECRET=$key FLICKER_E2E_DOCKS=1 \
  pnpm --filter @flicker/api exec tsx e2e/admin-server.ts &
server=$!
unset id key
pnpm --filter @flicker/web preview --host 127.0.0.1 --port 4173 --bypass-lock >/dev/null &
pnpm --filter @flicker/admin preview --host 127.0.0.1 --port 4175 >/dev/null &
helper=http://127.0.0.1:3002
until curl -fs "$helper/ready" >/dev/null 2>&1; do
  kill -0 "$server" 2>/dev/null || { echo "The test server stopped, see above" >&2; exit 1; }
  sleep 1
done
owner=$(curl -fs "$helper/unpaid?name=Sample%20Cafe" | jq -r .email)
team=$(curl -fs "$helper/superadmin?name=Test%20Admin" | jq -r .email)
cat <<END

Owner: http://localhost:4173          sign in as $owner
Team:  http://localhost:4175          sign in as $team
The code that would be emailed:       curl "$helper/otp?email=THE_ADDRESS"

Ready. Ctrl+C stops it.
END
wait
