# Going live

What to do, in order, once stage 0 is approved. Real names, addresses and ids are in the password vault, never here. Commands run on the owner's Mac, in `~/Flicker/repo`, on the commit to be released.

**Tried so far:** the server setup, installing, going back, restarts, making a backup, and the way from all four sites to the server, on a throwaway Ubuntu 24.04 machine and Cloudflare's local tools. Part A, for real, on 28 December 2026: all four sites reached a server on the Mac through the private link, and visitors' addresses, cookies and live updates got through, and two networks got separate request limits (A8). **Not tried:** the Google Cloud commands, and copying a backup to the real bucket.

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

## B. Once, before launch

| Step | Who | Cost |
|---|---|---|
| 1. Start Google Cloud's free trial on Flicker's account, make a project, and set a budget alert (Billing, Budgets & alerts) | Owner | Free for 90 days or $300, whichever ends first. It asks for a way to pay. If it wants a payment before the trial is active, stop |
| 2. `brew install --cask gcloud-cli`, `gcloud auth login` with Flicker's Google account, then `FLICKER_PROJECT=<id> FLICKER_MACHINE=e2-medium bash infra/cloud/create.sh` makes the server and the backup bucket | Owner | From the credit, then about Rs 1,300 a month with tax |
| 3. In Cloudflare, tunnel `flicker` as in A1, its token saved as `flicker/tunnel`. Then `pnpm dlx wrangler@4.177.0 vpc service create flicker --type http --http-port 3000 --ipv4 127.0.0.1 --tunnel-id <tunnel id>`, and note the id | Agent, with the owner | Free |
| 4. Brevo: a sender address and a key. Save both as below | Agent, with the owner | Free, 300 emails a day |
| 5. `sh scripts/secret.sh new flicker/auth`, and the backup key as in `infra/backup/README.md`. Public half: `flicker/backup-public-key` | Agent | Free |
| 6. Write the private backup key on paper | Owner | Without it, no backup can be read |
| 7. Approve the privacy, terms and refund wording. Keep it outside the repo | Owner | Free |
| 8. `pnpm dlx wrangler@4.177.0 kv namespace create flicker-legal` and note the id | Agent, with the owner | Free |
| 9. The web address, saved as below | Agent | Free |
| 10. The sites' own addresses, as described below | Owner, with an agent | Free |
| 11. In Flicker's Cloudflare account: check that the account email receives Workers daily request alerts (75% and 100%) and review **Manage Account → Notifications** | Owner | Free |
| 12. Before showing QR codes to diners, choose how to guard the 100,000/day free Workers quota (`infra/edge/README.md`): stay free on D-005, move to a Flicker-owned domain with 1 Free WAF rule, or plan Workers Paid (`$5`/month) | Owner | Free on D-005; paid options need approval |

For B4 and B9. Copy the key first, so that it is never typed or shown. The web address is the bare name only, such as `example.com`: no `https://` and no slash.

```bash
pbpaste | sh scripts/secret.sh put flicker/brevo-key
printf '%s' '<sender address>' | sh scripts/secret.sh put flicker/brevo-sender
printf '%s' '<bare name>' | sh scripts/secret.sh put flicker/public
```

If it says "exists", it was saved before. `sh scripts/secret.sh get flicker/public` shows the web address, which is no secret.

The price is an estimate from list prices: server $7.34, its address $3.65, 20 GB disk about $1, then 18% GST. Backups are a few rupees.

Settings the scripts need, none of them secret. Set them in the window that part C runs in, after the lines at the start of part A:

```bash
export FLICKER_PROJECT=<Google project id>
export FLICKER_LINK_PRODUCTION=<id from B3>
export FLICKER_STORE_PRODUCTION=<id from B8>
export SITE_NAME='<the name people see on the site and in every email>'
export SITE_URL=https://<bare name>
export SITE_APP_URL=https://app.<bare name>
```

If there are any, also `SITE_EMAIL` and `SITE_PHONE`. `SITE_NAME` may have letters, digits, spaces and `. , _ + -`.

For B10. In Flicker's Cloudflare, open each of the four projects, then Custom domains, and add its address: the bare name for `flicker-site`, and `app.`, `order.` or `admin.` in front of it for the others. Do this first: a record made before it gives error 522. If the domain's records are in another Cloudflare account or elsewhere, then add a `CNAME` record there for each, from the address to the project's `<something>.pages.dev`. Not tried yet between two accounts, so do it a day early. This works only for an address below a domain, such as `flicker.example.com`. For the domain itself (`example.com`), Cloudflare wants it in the same account as the pages.

**Getting the most from the trial.** The 90 days run out long before the $300 does, so start it only when the server is needed. Until it ends, use an `e2-medium`, as in B2, and do the load test then. Before day 80, change to the smallest size the test allows, outside meal hours. The server is down for a few minutes and starts everything by itself:

```bash
gcloud compute instances stop flicker --project "$FLICKER_PROJECT" --zone asia-south1-a
gcloud compute instances set-machine-type flicker --project "$FLICKER_PROJECT" --zone asia-south1-a --machine-type e2-micro
gcloud compute instances start flicker --project "$FLICKER_PROJECT" --zone asia-south1-a
bash scripts/release/server.sh status
```

**Cloudflare free-plan limit on D-005.** On the current setup (`anatomlabs.in` in another account, DNS-only CNAMEs to Flicker's Pages sites), Flicker has no zone WAF to put a rate-limiting rule in front of Pages Functions. See `infra/edge/README.md` for what Cloudflare Free offers (checked 28 December 2026) and the exact rule if Flicker later uses its own domain: `starts_with(http.request.uri.path, "/api/")`, counted by `IP`, `10 s` period, block `10 s` (`200`–`300` requests per 10 s keeps a full restaurant on shared Wi-Fi working; note a slow attacker staying under the threshold can still spend 100,000/day). Ask the owner before buying a domain or turning on Workers Paid.

## C. Launch

The owner runs these, outside meal hours. Each asks for the words "go live".

1. `bash scripts/release/server.sh setup`. Ends with "Ready".
2. `bash scripts/release/server.sh settings`. Ends with "Settings saved". It reads the vault and `SITE_NAME`.
3. `bash scripts/release/server.sh install`. Ends with "Running" and the version. If it adds that the tunnel is not connected, the token is wrong or Cloudflare is down: nobody can reach the server yet.
4. `node scripts/release/edge.mjs production`. The question names the Cloudflare account: check that it is Flicker's. A4 checked the production branch.
5. `node scripts/release/smoke.mjs <the four real addresses>`.
6. Sign in with a real email, once on a phone and once on a computer.
7. `bash scripts/release/server.sh superadmin`, with an email address no restaurant uses. Then sign in on the admin site, set up the authenticator and write the recovery codes on paper. Add a second superadmin under Team soon. Someone who loses both the phone and all recovery codes cannot get back in with that address: a superadmin takes them off the team and adds them with another address. If no superadmin is left who can sign in, run this command again with a new address.
8. **Put the legal pages in.** On the admin site, signed in as superadmin, open Home, Public site, Edit. For Business details, Privacy policy, Terms of service and Refund policy: paste the approved text, look at the preview, press Publish and confirm. Plain text: a line that starts with `## ` is a heading, `- ` a list item. Then `node scripts/release/smoke.mjs --launch <the public site first, then the other three>`. It fails while a legal page or the business details have nothing published: do not tell anyone the address before it passes.
9. `bash scripts/release/server.sh status` after the first backup, at most six hours later. It must show a time: `Last backup: Tue 2026-12-29 06:00:12 UTC (success)`. Without a time, none has run since the server last started, although it says success. The bucket must hold a new folder.
10. Restore that backup on the Mac, as `infra/backup/README.md` says. No real restaurant before this has worked once.
11. UptimeRobot, every 5 minutes: `/api/health` on the staff app (is it up — also fires within 5 minutes on Cloudflare Error 1027), `/api/health/faults` there too (503 when several things went wrong lately, so someone should look), and the site's first page. Add its `/privacy`, `/terms` and `/refunds` too: each visit refreshes the copy the site shows while the server is down. Check first that its free plan still allows business use; reports differ.

## Later releases

`server.sh install`, then `edge.mjs production`, then `smoke.mjs --launch`. The server goes first, so new pages never call something that is not there yet. If only the setup files changed, run `server.sh setup` first.

**Going back.** Server: `server.sh rollback`. Pages: Cloudflare, the project, Deployments, "Rollback" on the one before.

**If the backup itself is broken**, it also stops the install that would repair it. Copy the newest backup folder off the server first, then `server.sh install without-backup`.

**If it is down.** `server.sh status` first. `flicker-tunnel` not active: the token or Cloudflare. `flicker-api` not active: the last release or its settings. Both active: Cloudflare's status page, or check Workers requests for Error 1027 below.

**When daily Cloudflare requests run out (Error 1027).** All `/api/*` calls on all four sites — and the public site's `/privacy`, `/terms` and `/refunds` Pages Functions — return Cloudflare Error 1027 until **05:30 IST (00:00 UTC)**. Static app files keep loading. Set-up tills treat the HTML error page as offline (`online: false`), keep PIN sign-in working for staff seen in the last 14 days, and hold new offline-capable records encrypted in the device outbox until `/api/*` answers again. Diners' QR ordering, email sign-in, live updates, new device setup, and voids/refunds pause until reset. Check:
1. Confirm the owner received the Cloudflare email alert (75% / 100%) and UptimeRobot `/api/health` alert.
2. Run `bash scripts/release/server.sh status` to confirm the VM, API, and tunnel are still healthy.
3. In Cloudflare (**Workers & Pages → flicker-api → Metrics**), check whether the spike came from real traffic or abuse. If a restaurant's table code was leaked, have staff replace that code once API access returns (or at reset) — replacing it ends old visits and resets that place's visit-start limits immediately.
4. Either wait for the **05:30 IST** reset (queued staff records sync automatically once `/api/*` returns) or, with owner approval, enable Workers Paid (`$5`/month) to restore service at once. Full notes: `infra/edge/README.md`.

## Dates

- **Day 80 of the Google trial:** move to a paid account. Otherwise Google stops the server on day 90 and deletes it 30 days later.
- **When a day passes 70,000 requests** (Cloudflare, Workers): plan the paid plan, $5 a month (ask the owner first; check the Rs 1,000–1,500/month budget). The free one stops at 100,000 a day at 05:30 IST, for all restaurants together (`infra/edge/README.md`).
- **Every month:** the restore test. **Every three months:** Node, the tunnel program and Wrangler versions in `infra/server/setup.sh` and `scripts/release/edge.mjs`.
