#!/bin/bash
# Makes the server and the backup bucket in Google Cloud, Mumbai. This starts costs, so the owner
# runs it. Safe to run again: what exists is left as it is.
# Usage: FLICKER_PROJECT=<project id> bash infra/cloud/create.sh
set -euo pipefail

: "${FLICKER_PROJECT:?Set FLICKER_PROJECT to the Google Cloud project id}"
REGION=asia-south1
ZONE=asia-south1-a
BUCKET="$FLICKER_PROJECT-backup"
SERVER_ACCOUNT="flicker-server@$FLICKER_PROJECT.iam.gserviceaccount.com"
gc() { gcloud --project "$FLICKER_PROJECT" --quiet "$@"; }

[ -t 0 ] || { echo 'Only the owner runs this, by hand' >&2; exit 1; }
echo "This makes one e2-micro server and one bucket in Mumbai, about Rs 1,300 a month with tax"
echo "(nothing while the free credit lasts), in the project $FLICKER_PROJECT."
read -r -p 'Type "create" to continue: ' answer
[ "$answer" = create ] || { echo 'Nothing was made'; exit 1; }

gc services enable compute.googleapis.com iap.googleapis.com storage.googleapis.com

# Its own network, which lets nothing in except Google's signed-in SSH.
gc compute networks describe flicker >/dev/null 2>&1 ||
  gc compute networks create flicker --subnet-mode=custom
gc compute networks subnets describe flicker --region "$REGION" >/dev/null 2>&1 ||
  gc compute networks subnets create flicker --network flicker --region "$REGION" --range 10.10.0.0/28
gc compute firewall-rules describe flicker-ssh >/dev/null 2>&1 ||
  gc compute firewall-rules create flicker-ssh --network flicker --direction INGRESS \
    --allow tcp:22 --source-ranges 35.235.240.0/20

gc iam service-accounts describe "$SERVER_ACCOUNT" >/dev/null 2>&1 ||
  gc iam service-accounts create flicker-server --display-name 'Flicker server'

gc storage buckets describe "gs://$BUCKET" >/dev/null 2>&1 ||
  gc storage buckets create "gs://$BUCKET" --location "$REGION" --uniform-bucket-level-access \
    --public-access-prevention
lifecycle=$(mktemp)
trap 'rm -f "$lifecycle"' EXIT
echo '{"rule":[{"action":{"type":"Delete"},"condition":{"age":35}}]}' >"$lifecycle"
gc storage buckets update "gs://$BUCKET" --lifecycle-file "$lifecycle"
# The server may add backups but never read, change or delete one, so a break-in cannot either.
gc storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member "serviceAccount:$SERVER_ACCOUNT" --role roles/storage.objectCreator >/dev/null

gc compute instances describe flicker --zone "$ZONE" >/dev/null 2>&1 ||
  gc compute instances create flicker --zone "$ZONE" --machine-type e2-micro \
    --image-family ubuntu-2404-lts-amd64 --image-project ubuntu-os-cloud \
    --boot-disk-size 20GB --boot-disk-type pd-standard --no-boot-disk-auto-delete \
    --network flicker --subnet flicker \
    --service-account "$SERVER_ACCOUNT" \
    --scopes https://www.googleapis.com/auth/devstorage.read_write \
    --metadata enable-oslogin=TRUE \
    --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring \
    --deletion-protection
echo 'Made. Next: bash scripts/release/server.sh setup'
