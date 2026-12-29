#!/bin/bash
# Makes the server and the backup bucket in Google Cloud, Mumbai. This starts costs, so the owner
# runs it. Safe to run again: what exists is left as it is.
# Usage: FLICKER_PROJECT=<project id> bash infra/cloud/create.sh
# FLICKER_MACHINE picks another size. A bigger one is worth using while the free credit lasts.
set -euo pipefail

: "${FLICKER_PROJECT:?Set FLICKER_PROJECT to the Google Cloud project id}"
REGION=asia-south1
ZONE=asia-south1-a
MACHINE=${FLICKER_MACHINE:-e2-micro}
BUCKET="$FLICKER_PROJECT-backup"
SERVER_ACCOUNT="flicker-server@$FLICKER_PROJECT.iam.gserviceaccount.com"
gc() { gcloud --project "$FLICKER_PROJECT" --quiet "$@"; }

[ -t 0 ] || { echo 'Only the owner runs this, by hand' >&2; exit 1; }
echo "This makes one $MACHINE server and one bucket in Mumbai, in the project $FLICKER_PROJECT."
echo "The free credit pays while it lasts. After that an e2-micro is about Rs 1,300 a month with"
echo "tax, and bigger ones cost more."
read -r -p 'Type "create" to continue: ' answer
[ "$answer" = create ] || { echo 'Nothing was made'; exit 1; }

gc services enable compute.googleapis.com iam.googleapis.com iap.googleapis.com storage.googleapis.com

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
# Backup folders start with the year. The lists of deleted customers stay longer than any backup,
# because an old backup may be restored only with a list newer than itself.
# Google keeps what is deleted for 7 more days (soft delete), so 28 days here are 35 in all: the five
# weeks that customers are told.
cat >"$lifecycle" <<'RULES'
{"rule":[
  {"action":{"type":"Delete"},"condition":{"age":28,"matchesPrefix":["2"]}},
  {"action":{"type":"Delete"},"condition":{"age":60,"matchesPrefix":["deleted/"]}}
]}
RULES
gc storage buckets update "gs://$BUCKET" --lifecycle-file "$lifecycle"
# The server may add backups but never read, change or delete one, so a break-in cannot either.
gc storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member "serviceAccount:$SERVER_ACCOUNT" --role roles/storage.objectCreator >/dev/null

# The disk has a name of its own. Named after the server, Google would give a new server the disk of
# the one before it, if that still exists.
gc compute instances describe flicker --zone "$ZONE" >/dev/null 2>&1 ||
  gc compute instances create flicker --zone "$ZONE" --machine-type "$MACHINE" \
    --create-disk "boot=yes,name=flicker-$(date -u +%Y%m%d%H%M%S),image-family=ubuntu-2404-lts-amd64,image-project=ubuntu-os-cloud,size=20GB,type=pd-standard,auto-delete=no" \
    --network flicker --subnet flicker \
    --service-account "$SERVER_ACCOUNT" \
    --scopes https://www.googleapis.com/auth/devstorage.read_write \
    --metadata enable-oslogin=TRUE \
    --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring \
    --deletion-protection
echo 'Made. Next: bash scripts/release/server.sh setup'
