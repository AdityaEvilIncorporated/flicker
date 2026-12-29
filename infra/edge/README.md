# Cloudflare edge limits and fallback

Checked against Cloudflare's official documentation on 28 December 2026. Do not enable any paid plan or buy a domain without the owner's approval.

## What the Free plan includes

- **Workers and Pages Functions:** `100,000` requests/day shared across the whole Flicker account, resetting at **00:00 UTC (05:30 IST)**. Static files on Pages are free and unlimited; `_routes.json` limits Functions to `["/api/*"]`.
- **Service Binding (`function.mjs` → `worker.mjs`):** on Workers Free/Standard, the call from the Pages Function to the Worker through a Service Binding counts as **1 request** (not 2).
- **WAF Rate Limiting rules (Free zone plan):** **1 rule per zone**. Expression fields are limited to `Path` and `Verified Bot` only (no `Host`, `Method`, or headers). Counting is by `IP` only, with a fixed **10 s** counting period and **10 s** mitigation timeout. Requests blocked by WAF do not run Pages Functions or Workers, so they do **not** spend the 100,000/day quota.
- **Workers Rate Limiting binding (`ratelimits`):** available on Workers Free with per-location approximate counts (`10 s` or `60 s`). It runs *inside* the Worker, so blocked requests **still count** toward the 100,000/day quota. It protects the VM and Postgres, not the daily Worker quota.

## Current cross-account limitation (D-005)

Under D-005, the domain stays in another Cloudflare account and each Flicker site (`$BASE`, `app.$BASE`, `order.$BASE`, `admin.$BASE`) is a Pages custom domain reached through a **DNS-only** CNAME.

Cloudflare WAF Rate Limiting rules run only on **proxied (orange-cloud)** zones in the account that owns the domain. Because Flicker's account has no zone for `$BASE`, Flicker cannot deploy a WAF Rate Limiting rule today, and the other account's WAF rules do not run on Flicker's subdomains.

## Options for the owner

| Option | Cost | Stops a flood before 100k/day? | Notes |
|---|---|---|---|
| **Stay on D-005 Free** | Free | No | Origin limits protect Postgres and the VM; static pages stay free; one address sending >100,000 `/api/*` requests/day can still exhaust the quota until 05:30 IST. |
| **Dedicated Flicker domain in Flicker's Cloudflare account** | Domain renewal (paid; ask owner) | Stops fast bursts | Gives Flicker its own proxied zone with **1 Free WAF rule** on `starts_with(http.request.uri.path, "/api/")`, by `IP`, `10 s` window, block `10 s` (e.g. `200`–`300` req / 10 s to avoid blocking a full restaurant on shared Wi-Fi). **Caveat:** because Free WAF uses a 10 s window, a patient attacker pacing just under that threshold can still consume 100,000 requests over ~1–2 hours. |
| **Workers Paid** | `$5`/month + usage (paid; ask owner) | Removes the 100k/day cliff | `10 million` requests/month included (`+$0.30` per extra million) with budget alerts and an optional spending cap. Combined with the Mumbai VM (~Rs 1,300/month with tax), check against the Rs 1,000–1,500/month target before enabling. |
| **Direct DNS to the server** | Free | Bypasses Workers | Exposes the server IP directly (`specs/architecture.md`); only with explicit owner approval. |

We do **not** add a `ratelimits` binding to `worker.mjs` by default because it would not protect the 100k/day quota and adds an account-specific `namespace_id` before any paid/domain decision is made.

## When the 100,000/day allowance runs out (Error 1027)

There is no public origin behind Pages (the VM only accepts traffic from the private tunnel), so fail-open is not possible on the service binding.

- **What breaks:** Cloudflare returns **Error 1027** (HTML error page) on `/api/*` across all four sites (`$BASE`, `app.$BASE`, `order.$BASE`, `admin.$BASE`) — and on the public site's `/privacy`, `/terms`, and `/refunds` Pages Functions (which share the same Workers daily request quota) — until **00:00 UTC (05:30 IST)**. Diners' QR ordering, email sign-in, new device setup, live updates (`/api/live`), and online-only actions (voids, refunds) wait until the reset or an upgrade.
- **How staff keep working:**
  - Static app files (`index.html`, JS, CSS, icons) are served directly by Cloudflare Pages outside `_routes.json`, so already-open and reloaded apps still load.
  - Because Error 1027 is HTML (not JSON), the offline client (`packages/station/offline/client/client.ts`) fails `res.json()` and sets `online: false` — treating it the same as lost internet (not as `PIN_LOCKED`).
  - Set-up tills continue offline PIN sign-in and manager approval for staff who signed in with internet in the last 14 days (per `packages/station/offline/README.md`).
  - New offline-capable records are saved encrypted in the device outbox and automatically retry until `/api/*` answers JSON again, with no loss or duplication.
- **How the owner is told:**
  1. **Cloudflare email alerts (Free):** Cloudflare emails the account owner's registered address at **75%** and **100%** of the daily Workers free request quota.
  2. **UptimeRobot (`docs/LAUNCH.md` step C11):** pings `/api/health` on `app.$BASE` every 5 minutes. Error 1027 stops it returning HTTP 200, alerting the owner within 5 minutes even while the VM and Postgres remain healthy.
