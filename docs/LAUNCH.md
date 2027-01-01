# Going live

What to do, in order, once stage 0 is approved. Real names, addresses and ids are in the password vault, never here. Commands run on the owner's Mac, in `~/Flicker/repo`, on the commit to be released.

**Tried so far:** the server setup, installing, going back, restarts, making a backup, and the way from all four sites to the server, on a throwaway Ubuntu 24.04 machine and Cloudflare's local tools. Part A, for real, on 28 December 2026: all four sites reached a server on the Mac through the private link, and visitors' addresses, cookies and live updates got through, and two networks got separate request limits (A8). **Not tried:** the Google Cloud commands, and copying a backup to the real bucket and fetching it back. The restore onto a server (`infra/server/RESTORE.md`) and the alarm for failed backups were tried on throwaway machines.

## How it fits together

Visitor → site (Cloudflare Pages) → its `/api/*` Function → Worker → private link → tunnel → API on the server → Postgres on the same server.

- The Worker has no address of its own, and the server accepts nothing from the internet except Google's signed-in SSH.
- Postgres has no passwords and no network port. It asks Linux which user is calling. There is one API process with a fixed number of connections, so PgBouncer is left out until a second process needs it.
- A release is one file. Installing it backs up, prepares the databases, starts the new version and watches it for ten seconds. If it is not healthy, the version before starts again by itself.
- Tables are never changed back, so a release must not break the version before it. Remove a column one release after the code stopped using it.

## A. Preview, free

Made-up data only. The server and an empty database run on the Mac and vanish when stopped.

First open the vault with `flicker-unlock`. Then, in the same Terminal window, and again before part C:

```bash
export XDG_CONFIG_HOME=~/.config/flicker-cloudflare
export CLOUDFLARE_ACCOUNT_ID=<Flicker's>
pnpm dlx wrangler@4.177.0 whoami
git status --short
```

The first line keeps Flicker's Cloudflare login apart from any other. The second sends every Cloudflare command to Flicker's account. If `whoami` says you are not signed in, run it again with `login` instead. `git status` must print nothing: only saved work can be deployed.

1. In Flicker's Cloudflare: Networking, Tunnels, create `flicker-preview`. Copy its token, then `pbpaste | sh scripts/secret.sh put flicker/tunnel-preview`.
2. Make the private link and note the id it prints:
   `pnpm dlx wrangler@4.177.0 vpc service create flicker-preview --type http --http-port 3000 --ipv4 127.0.0.1 --tunnel-id <tunnel id>`
3. Start the tunnel in a second window and leave it running: `TUNNEL_TOKEN=$(sh scripts/secret.sh get flicker/tunnel-preview) cloudflared tunnel --metrics 127.0.0.1:20241 --protocol quic run`
   Then `curl -s http://127.0.0.1:20241/ready` must show status 200. It is what the server's own check reads.
4. Look at the four sites with `pnpm dlx wrangler@4.177.0 pages project list`: `flicker-app` (staff), `flicker-site` (public), `flicker-order` and `flicker-admin`. Each needs `main` as its production branch. If one is missing, make it with `pnpm dlx wrangler@4.177.0 pages project create <name> --production-branch main`. Do not let the first deploy make it: it suggests the current git branch. The list also shows each address, `<something>.pages.dev`. The preview is at `https://preview.<something>.pages.dev`.
5. Start the server in a third window and leave it running, with the four preview addresses, the staff app first. It is as strict as the real one, so it wants `https://` addresses and all three Brevo settings. Made-up ones do, but then no email is sent and nobody can sign in:

   ```bash
   FLICKER_ALLOWED_ORIGINS=<staff>,<public>,<order>,<admin> \
   BREVO_API_KEY=made-up BREVO_SENDER_EMAIL=preview@example.com BREVO_SENDER_NAME='Flicker preview' \
   pnpm --filter @flicker/api exec tsx ../../scripts/release/preview-api.mjs
   ```

6. Once: `pnpm dlx wrangler@4.177.0 kv namespace create flicker-legal-preview` and note the id it prints. The public site keeps a copy of its legal pages there, so they still show while the server is down.
   `FLICKER_LINK_PREVIEW=<link id> FLICKER_STORE_PREVIEW=<store id> node scripts/release/edge.mjs preview`
7. `node scripts/release/smoke.mjs <the four preview addresses>`. Expect "All good on 4 addresses".
8. **Check the visitor's address.** Run `curl -si <staff preview>/api/none | grep -i remaining` five times on Wi-Fi, then once on a phone's hotspot. Turn off any VPN, Cloudflare WARP included, or both look like one network. The hotspot must start again at 119. If it goes on counting down, the private link hides visitors' addresses and everyone shares one limit. Do not launch; the API must then read the address from another header.
9. **Check that a visitor cannot fake an address.** `curl -s -o /dev/null -w '%{http_code}\n' -H 'cf-connecting-ip: 203.0.113.7' <staff preview>/api/none` must print 403: Cloudflare refuses it before it reaches us. Then run A8's command with `-H 'x-forwarded-for: 203.0.113.7'` added. The count must go on down, not start again at 119.
10. **Check how requests are counted.** In Cloudflare, note today's requests under Workers & Pages. Run `for i in $(seq 100); do curl -s -o /dev/null <staff preview>/api/health; done`, wait ten minutes and look again. About 100 more is right. About 200 more means that each request counts twice: then the free plan holds 50,000 a day, not 100,000. Write the answer in `infra/edge/README.md`.

## B. Once, before launch

| Step | Who | Cost |
|---|---|---|
| 1. Start Google Cloud's free trial on Flicker's account, then make a project with a budget alert, as below | Owner | Free for 90 days or $300, whichever ends first. It asks for a way to pay. If it wants a payment before the trial is active, stop |
| 2. Make the server and the backup bucket, as below | Owner | From the credit, then about Rs 1,300 a month with tax |
| 3. In Cloudflare, tunnel `flicker` as in A1, its token saved as `flicker/tunnel`. Then `pnpm dlx wrangler@4.177.0 vpc service create flicker --type http --http-port 3000 --ipv4 127.0.0.1 --tunnel-id <tunnel id>`, and note the id | Agent, with the owner | Free |
| 4. Brevo: a sender address and a key. Save both as below | Agent, with the owner | Free, 300 emails a day |
| 5. `sh scripts/secret.sh new flicker/auth`, and the backup key as in `infra/backup/README.md`. Public half: `flicker/backup-public-key` | Agent | Free |
| 6. Write the private backup key on paper | Owner | Without it, no backup can be read |
| 7. Approve the privacy, terms and refund wording. Keep it outside the repo | Owner | Free |
| 8. `pnpm dlx wrangler@4.177.0 kv namespace create flicker-legal` and note the id | Agent, with the owner | Free |
| 9. The web address, saved as below | Agent | Free |
| 10. The sites' own addresses, as described below | Owner, with an agent | Free |
| 11. In Cloudflare, for each of the four sites: Settings, Runtime, Fail open / closed, choose **Fail closed**, for production. Otherwise no alarm goes off when the daily requests run out | Owner, with an agent | Free |
| 12. Before any restaurant shows a QR code: choose what protects the daily requests. The choices are in `infra/edge/README.md` | Owner | Free, or as listed there |

For B1. The first four lines are needed once on a computer. They keep Flicker's Google sign-in apart from any other, which stays as it was. Sign in with Flicker's account.

```bash
brew install --cask gcloud-cli
gcloud config configurations create flicker --no-activate
export CLOUDSDK_ACTIVE_CONFIG_NAME=flicker
gcloud auth login

export FLICKER_PROJECT=<a new project id>
BILL=$(gcloud billing accounts list --filter=open=true --format='value(name.basename())')
gcloud projects create "$FLICKER_PROJECT" --name=Flicker
gcloud billing projects link "$FLICKER_PROJECT" --billing-account="$BILL"
gcloud services enable billingbudgets.googleapis.com --project "$FLICKER_PROJECT"
```

Expect `billingEnabled: true`. Wait about three minutes, because a new project refuses its own owner at first (`USER_PROJECT_DENIED`). Then set the alert. It sends an email when the month's cost, after credits, reaches 10%, 50% and 100% of Rs 1,500. It does not stop anything.

```bash
gcloud billing budgets create --billing-account="$BILL" --billing-project="$FLICKER_PROJECT" --display-name=Flicker --budget-amount=1500INR --threshold-rule=percent=0.1 --threshold-rule=percent=0.5 --threshold-rule=percent=1.0
```

For B2, in the same window. It can be run again if it stops halfway: what exists is left as it is. If the bucket was made before T-061 was merged, run it once more: the old rule also deletes the lists of deleted customers after 35 days, and this replaces the rule.

```bash
FLICKER_MACHINE=e2-medium bash infra/cloud/create.sh
```

For B4 and B9. Copy the key first, so that it is never typed or shown. The web address is the bare name only, such as `example.com`: no `https://` and no slash.

```bash
pbpaste | sh scripts/secret.sh put flicker/brevo-key
printf '%s' '<sender address>' | sh scripts/secret.sh put flicker/brevo-sender
printf '%s' '<bare name>' | sh scripts/secret.sh put flicker/web-address
```

`sh scripts/secret.sh get flicker/web-address` shows the web address again, which is no secret. It must be exactly the bare name.

The price is an estimate from list prices: server $7.34, its address $3.65, 20 GB disk about $1, then 18% GST. Backups are a few rupees.

Settings the scripts need, none of them secret. Set them in the window that part C runs in, after the lines at the start of part A:

```bash
export CLOUDSDK_ACTIVE_CONFIG_NAME=flicker
export FLICKER_PROJECT=<Google project id>
export FLICKER_LINK_PRODUCTION=<id from B3>
export FLICKER_STORE_PRODUCTION=<id from B8>
export SITE_NAME='<the name people see on every site, the installed app and in every email>'
export SITE_URL=https://<bare name>
export SITE_APP_URL=https://app.<bare name>
```

If there are any, also `SITE_EMAIL` and `SITE_PHONE`. `SITE_NAME` may have letters, digits, spaces and `. , _ + -`.

For B10. In Flicker's Cloudflare, open each of the four projects, then Custom domains, and add its address: the bare name for `flicker-site`, and `app.`, `order.` or `admin.` in front of it for the others. Do this first: a record made before it gives error 522. If the domain's records are in another Cloudflare account or elsewhere, then add a `CNAME` record there for each, from the address to the project's `<something>.pages.dev`. Not tried yet between two accounts, so do it a day early. This works only for an address below a domain, such as `flicker.example.com`. For the domain itself (`example.com`), Cloudflare wants it in the same account as the pages.

**Getting the most from the trial.** The 90 days run out long before the $300 does, so start it only when the server is needed. Until it ends, use an `e2-medium`, as in B2, and do the load test then. Before day 80, change to the smallest size the test allows, outside meal hours. For QR ordering an `e2-micro` was too slow with 30 busy tables, in a test on another computer (T-047). The server is down for a few minutes and starts everything by itself:

```bash
gcloud compute instances stop flicker --project "$FLICKER_PROJECT" --zone asia-south1-a
gcloud compute instances set-machine-type flicker --project "$FLICKER_PROJECT" --zone asia-south1-a --machine-type e2-micro
gcloud compute instances start flicker --project "$FLICKER_PROJECT" --zone asia-south1-a
bash scripts/release/server.sh status
```

## C. Launch

The owner runs these, outside meal hours. Each asks for the words "go live".

1. `bash scripts/release/server.sh setup`. Ends with "Ready".
2. `bash scripts/release/server.sh settings`. Ends with "Settings saved". It reads the vault and `SITE_NAME`.
3. `bash scripts/release/server.sh install`. Ends with "Running" and the version, and the first time with "Making the first backup". If it adds that the tunnel is not connected, the token is wrong or Cloudflare is down: nobody can reach the server yet.
4. `node scripts/release/edge.mjs production`. The question names the Cloudflare account: check that it is Flicker's. A4 checked the production branch.
5. `node scripts/release/smoke.mjs <the four real addresses>`.
6. Sign in with a real email, once on a phone and once on a computer.
7. `bash scripts/release/server.sh superadmin`, with an email address no restaurant uses. Then sign in on the admin site, set up the authenticator and write the recovery codes on paper. Add a second superadmin under Team soon. Someone who loses both the phone and all recovery codes cannot get back in with that address: a superadmin takes them off the team and adds them with another address. If no superadmin is left who can sign in, run this command again with a new address.
8. **Put the legal pages in.** On the admin site, signed in as superadmin, open Home, Public site, Edit. For Business details, Privacy policy, Terms of service and Refund policy: paste the approved text, look at the preview, press Publish and confirm. Plain text: a line that starts with `## ` is a heading, `- ` a list item. Then `node scripts/release/smoke.mjs --launch <the public site first, then the other three>`. It fails while a legal page or the business details have nothing published: do not tell anyone the address before it passes.
9. **Say what can be asked for.** On the admin site open Prices. Finished features are "Live". The others say what they wait for, and a superadmin can change any of them. A price there is optional: every restaurant gets its own while its request is approved, and a price in the list only fills in that form. "Beta" lets the team give a feature to a pilot restaurant, but sign-up still does not offer it. Leave everything else as "Coming soon". Then open sign-up and look at what it offers.
10. `bash scripts/release/server.sh status`, ten minutes after C3, which also makes the first backup. `Last good backup` and `Last good list of deleted customers` must each show a time, not "never", and `Backup alarm` must say `{"ok":true}`. The bucket must hold a new folder, and `deleted` with at least one file.
11. Restore a backup on the Mac that was made after step 6: one from before anybody signed in has nothing to try and is refused. Do it as `infra/backup/README.md` says. It needs the bucket's folder `deleted` next to the backup, so that deleted customers stay deleted. Without it, the restore stops. No real restaurant before this has worked once.
12. UptimeRobot, every 5 minutes: `/api/health` on the staff app (is it up), `/api/health/faults` there too (503 when several things went wrong lately, so someone should look), `/api/health/backups` there as a third one named "Backups" (503 when backups, or the lists of deleted customers, failed several times in a row; `infra/backup/README.md` says what to do), `/api/health/logs` as a fourth one named "Logs" (503 when the logs run out of room; see below), and the site's first page. Add its `/privacy`, `/terms` and `/refunds` too: each visit refreshes the copy the site shows while the server is down. Its help page says the free plan allows business use (read on 29 December 2026).

**Restaurants paying us.** Live keys, the webhook, the first real payment and autopay: `docs/REAL-PAYMENTS.md`.

## Later releases

A version is a tag on `main`. Outside meal hours, on the Mac:

```bash
source ~/Flicker/launch-env.sh && git fetch --tags && git checkout v1.2.0 && pnpm install --frozen-lockfile
bash scripts/release/server.sh install v1.2.0
gh workflow run deploy-production.yml --ref main -f tag=v1.2.0
```

1. The server first, so new pages never call something that is not there yet. It backs up, and goes back by itself if the new version is not healthy. If the setup files changed (`infra/server`), run `server.sh setup` before it.
2. The workflow then puts the four sites live and opens each at its real address. It stops before it changes anything if the tag is not on `main` or the server does not run this very version (`/api/version`). Only the owner's GitHub login can start it. Do it straight after the server.

Without the workflow: `node scripts/release/edge.mjs production v1.2.0`, then `smoke.mjs --launch`. Both checks are the same. Without a tag, `install` and `production` ask for the words "go live", as at launch.

**What GitHub holds**, all as Actions secrets, because the repo and its logs are public: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `FLICKER_LINK_PRODUCTION`, `FLICKER_STORE_PRODUCTION`, `SITE_NAME`, `SITE_URL`, `SITE_APP_URL`, `SITE_EMAIL`, `SITE_PHONE`. The token is for Flicker's Cloudflare account only, with Account rights Cloudflare Pages: Edit, Workers Scripts: Edit, Workers KV Storage: Edit, and Account Settings: Read. If the deploy says that the private link is not allowed, add Connectivity Directory: Bind. It is saved in the vault too (`flicker/cloudflare-deploy`).

**Running setup again** on a server in use changes only what is new in the setup files. The API and the database keep running, unless a changed database setting needs a restart, Ubuntu has a newer Postgres, or the tunnel program has a new version. So do it outside meal hours.

**Going back.** Server: `server.sh rollback`. Pages: the workflow with the tag before, once the server runs it, or in Cloudflare the project, Deployments, "Rollback" on the one before.

**If the backup itself is broken**, it also stops the install that would repair it. Copy the newest backup folder off the server first, then `server.sh install without-backup`.

**A flood loses log lines.** From one service the server keeps about 10,000 lines in 30 seconds, more while the disk is emptier, and drops the rest. In tests, 20,000 requests in 4 seconds lost none and 100,000 at full speed lost more than half of their lines. This shows whether it happened: each line it prints says how many were dropped and from which service. The line comes with that service's first log line after the flood. No lines means nothing was dropped.

```bash
gcloud compute ssh flicker --project "$FLICKER_PROJECT" --zone asia-south1-a --tunnel-through-iap --command 'sudo journalctl -q -t systemd-journald -g Suppressed --no-pager'
```

**Table codes stay out of the logs.** The tunnel program writes the whole address of a request that failed, and a printed table code can be part of it. The server leaves those lines out (`LogFilterPatterns` in `infra/server/systemd/flicker-tunnel.service`). The line before each one stays and says what went wrong, and so do all lines about the tunnel itself. Lines written before this was set up stay until they are 180 days old.

**If the logs run out of room.** The server keeps every log for 180 days, up to 6 GB, and leaves the last 4 GB of the disk to the database. A request takes 819 bytes there (measured), so that is enough for about 43,000 requests on every day of the half year. The "Logs" check goes off before anything is lost, once less than half a GB is left. `server.sh status` shows how far back the logs go, how much they use and the free disk. Then make the disk bigger, which needs no stop and costs about Rs 5 a month for each GB (an estimate). A disk cannot be made smaller again. The disk's name is in the first command's answer:

```bash
gcloud compute instances describe flicker --project "$FLICKER_PROJECT" --zone asia-south1-a --format='value(disks[0].source.basename())'
gcloud compute disks resize <disk name> --size 30GB --project "$FLICKER_PROJECT" --zone asia-south1-a
gcloud compute ssh flicker --project "$FLICKER_PROJECT" --zone asia-south1-a --tunnel-through-iap --command 'sudo growpart /dev/sda 1; sudo resize2fs /dev/sda1; df -h /'
```

If the 6 GB are full and not the disk, raise `SystemMaxUse` in `infra/server/journald.conf` as well and run `server.sh setup`. Not tried on Google. If the disk still fills up to its last 2 GB, the server deletes its oldest logs so that the database can go on.

**If the server or its data is lost.** Follow `infra/server/RESTORE.md`, step by step. It works on a new machine and on the one that is there, and keeps the old databases until the owner drops them by name.

**If somebody broke in, or data got out.** Follow `docs/INCIDENT.md` at once: the report to CERT-In is due within 6 hours of noticing.

**If it is down.** `server.sh status` first. `flicker-tunnel` not active: the token or Cloudflare. `flicker-api` not active: the last release or its settings. Both active: the daily requests (next), then Cloudflare's status page.

**When the daily requests run out.** `/api` on every site shows Cloudflare's error 1027 until 05:30 India time, and UptimeRobot reports the staff app as down. Set-up tills go on offline; QR ordering stops (`infra/edge/README.md`).

1. `bash scripts/release/server.sh status`: the server and the tunnel are up.
2. In Cloudflare, Workers & Pages, the day's requests are at the limit.
3. Wait until 05:30, or the owner turns on Workers Paid ($5 a month or more), which helps at once. What tills have saved is sent by itself.
4. If it was one table's code, that restaurant replaces the code once `/api` answers again. That stops new visits with it, but not the requests: if they go on, only the paid plan or a domain of our own helps.

## The test restaurant

One made-up restaurant on the real server, with every feature on, for trying things out. Its name says that its data is made up. Everything in it comes from `apps/api/test-cafe/data.ts`.

1. Once: `node scripts/release/test-cafe.mjs sign-in`, with the owner's address on stdin. Take one that you can read and that has no restaurant yet. It makes a PIN for each role and saves everything in the vault as `flicker/test-cafe`.
2. `node scripts/release/test-cafe.mjs run`, from the version that the server runs. Again after each release: it adds what is new and leaves the rest as it is.
3. The owner signs in on the staff app by email and accepts the agreement. Until then it does nothing, as with every restaurant, and step 2 refuses to run again.

## Dates

- **Day 80 of the Google trial:** move to a paid account. Otherwise Google stops the server on day 90 and deletes it 30 days later.
- **When a day passes 70,000 requests** (Cloudflare, Workers): plan the paid plan, $5 a month. The free one stops at 100,000 a day, for all restaurants together. If A10 showed that requests count twice, plan it at 35,000.
- **Every month:** the restore test. **Every three months:** Node, the tunnel program and Wrangler versions in `infra/server/setup.sh` and `scripts/release/edge.mjs`.
