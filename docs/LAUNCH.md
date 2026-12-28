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

First, in the same Terminal window: `export CLOUDFLARE_ACCOUNT_ID=<Flicker's>`. Every Cloudflare command below then goes to Flicker's account, whoever is signed in. Do the same before part C.

1. In Flicker's Cloudflare: Networking, Tunnels, create `flicker-preview`. Save its token as `flicker/tunnel-preview` with `scripts/secret.sh put`.
2. Make the private link and note the id it prints:
   `pnpm dlx wrangler@4.177.0 vpc service create flicker-preview --type http --http-port 3000 --ipv4 127.0.0.1 --tunnel-id <tunnel id>`
3. Start the tunnel: `TUNNEL_TOKEN=$(sh scripts/secret.sh get flicker/tunnel-preview) cloudflared tunnel --metrics 127.0.0.1:20241 --protocol quic run`
   Then `curl -s http://127.0.0.1:20241/ready` must show status 200. It is what the server's own check reads.
4. Start the server, with the preview addresses of the four sites in `FLICKER_ALLOWED_ORIGINS` (the staff app first) and the Brevo settings, `BREVO_SENDER_NAME` among them (the name people see in every email; the server does not start without it):
   `pnpm --filter @flicker/api exec tsx ../../scripts/release/preview-api.mjs`
5. Look at the four sites with `pnpm dlx wrangler@4.177.0 pages project list`. Each needs `main` as its production branch. If one is missing, make it with `pages project create <name> --production-branch main`. Do not let the first deploy make it: it suggests the current git branch.
6. Once: `pnpm dlx wrangler@4.177.0 kv namespace create flicker-legal-preview` and note the id it prints. The public site keeps a copy of its legal pages there, so they still show while the server is down.
   `FLICKER_LINK_PREVIEW=<link id> FLICKER_STORE_PREVIEW=<store id> node scripts/release/edge.mjs preview`
7. `node scripts/release/smoke.mjs <the four preview addresses>`. Expect "All good on 4 addresses".
8. **Check the visitor's address.** Run `curl -si <staff preview>/api/none | grep -i remaining` five times on Wi-Fi, then once on a phone's hotspot. Turn off any VPN, Cloudflare WARP included, or both look like one network. The hotspot must start again at 119. If it goes on counting down, the private link hides visitors' addresses and everyone shares one limit. Do not launch; the API must then read the address from another header.
9. **Check that a visitor cannot fake an address.** `curl -s -o /dev/null -w '%{http_code}\n' -H 'cf-connecting-ip: 203.0.113.7' <staff preview>/api/none` must print 403: Cloudflare refuses it before it reaches us. Then run A8's command with `-H 'x-forwarded-for: 203.0.113.7'` added. The count must go on down, not start again at 119.

## B. Once, before launch

| Step | Who | Cost |
|---|---|---|
| 1. Start Google Cloud's free trial on Flicker's account, make a project, and set a budget alert | Owner | Free for 90 days or $300, whichever ends first. A card is needed |
| 2. `FLICKER_PROJECT=<id> bash infra/cloud/create.sh` makes the server and the backup bucket | Owner | From the credit, then about Rs 1,300 a month with tax |
| 3. Tunnel `flicker` and link `flicker` in Cloudflare, as in A1 and A2. Token: `flicker/tunnel` | Agent, with the owner | Free |
| 4. Brevo: a sender address and a key. Vault: `flicker/brevo-sender`, `flicker/brevo-key` | Agent, with the owner | Free, 300 emails a day |
| 5. `sh scripts/secret.sh new flicker/auth`, and the backup key as in `infra/backup/README.md`. Public half: `flicker/backup-public-key` | Agent | Free |
| 6. Write the private backup key on paper | Owner | Without it, no backup can be read |
| 7. Approve the privacy, terms and refund wording. Keep it outside the repo | Owner | Free |
| 8. `pnpm dlx wrangler@4.177.0 kv namespace create flicker-legal` and note the id | Agent, with the owner | Free |

The price is an estimate from list prices: server $7.34, its address $3.65, 20 GB disk about $1, then 18% GST. Backups are a few rupees.

Settings the scripts need, none of them secret: `FLICKER_PROJECT`, `CLOUDFLARE_ACCOUNT_ID`, `FLICKER_LINK_PRODUCTION`, `FLICKER_STORE_PRODUCTION`, `SITE_NAME`, `SITE_URL`, `SITE_APP_URL`, and `SITE_EMAIL` and `SITE_PHONE` when there are any.

**Getting the most from the trial.** The 90 days run out long before the $300 does, so start it only when the server is needed: when T-016 is in review, a few days before launch, in case the payment method is refused. Until it ends, use an `e2-medium` (`FLICKER_MACHINE=e2-medium`) and do the load test then. Before day 80, change to the smallest size the test allows: stop the server, `gcloud compute instances set-machine-type`, start it.

## C. Launch

The owner runs these, outside meal hours. Each asks for the words "go live".

1. `bash scripts/release/server.sh setup`. Ends with "Ready".
2. `bash scripts/release/server.sh settings`. Ends with "Settings saved". `SITE_NAME` must be set: it is the name people see in every email.
3. `bash scripts/release/server.sh install`. Ends with "Running" and the version. If it adds that the tunnel is not connected, the token is wrong or Cloudflare is down: nobody can reach the server yet.
4. `node scripts/release/edge.mjs production`. The question names the Cloudflare account: check that it is Flicker's. A5 checked the production branch.
5. `node scripts/release/smoke.mjs <the four real addresses>`.
6. Sign in with a real email, once on a phone and once on a computer.
7. `bash scripts/release/server.sh superadmin`, with an email address no restaurant uses. Then sign in on the admin site, set up the authenticator and write the recovery codes on paper. Add a second superadmin under Team soon. Someone who loses both the phone and all recovery codes cannot get back in with that address: a superadmin takes them off the team and adds them with another address. If no superadmin is left who can sign in, run this command again with a new address.
8. **Put the legal pages in.** On the admin site, signed in as superadmin, open Home, Public site, Edit. For Business details, Privacy policy, Terms of service and Refund policy: paste the approved text, look at the preview, press Publish and confirm. Plain text: a line that starts with `## ` is a heading, `- ` a list item. Then `node scripts/release/smoke.mjs --launch <the public site first, then the other three>`. It fails while a legal page or the business details have nothing published: do not tell anyone the address before it passes.
9. `bash scripts/release/server.sh status` after the first backup. "Last backup" must say success, and the bucket must hold a new folder.
10. Restore that backup on the Mac, as `infra/backup/README.md` says. No real restaurant before this has worked once.
11. UptimeRobot, every 5 minutes: `/api/health` on the staff app (is it up), `/api/health/faults` there too (503 when several things went wrong lately, so someone should look), and the site's first page. Add its `/privacy`, `/terms` and `/refunds` too: each visit refreshes the copy the site shows while the server is down. Check first that its free plan still allows business use; reports differ.

## Later releases

`server.sh install`, then `edge.mjs production`, then `smoke.mjs --launch`. The server goes first, so new pages never call something that is not there yet. If only the setup files changed, run `server.sh setup` first.

**Going back.** Server: `server.sh rollback`. Pages: Cloudflare, the project, Deployments, "Rollback" on the one before.

**If the backup itself is broken**, it also stops the install that would repair it. Copy the newest backup folder off the server first, then `server.sh install without-backup`.

**If it is down.** `server.sh status` first. `flicker-tunnel` not active: the token or Cloudflare. `flicker-api` not active: the last release or its settings. Both active: Cloudflare's status page.

## Dates

- **Day 80 of the Google trial:** move to a paid account. Otherwise Google stops the server on day 90 and deletes it 30 days later.
- **When a day passes 70,000 requests** (Cloudflare, Workers): plan the paid plan, $5 a month. The free one stops at 100,000 a day, for all restaurants together.
- **Every month:** the restore test. **Every three months:** Node, the tunnel program and Wrangler versions in `infra/server/setup.sh` and `scripts/release/edge.mjs`.
