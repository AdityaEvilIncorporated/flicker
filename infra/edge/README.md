# Cloudflare: the free daily requests

Checked against Cloudflare's guides on 29 December 2026. Nothing here has been tried on the real addresses yet.

## What the free plan gives

- [100,000 requests a day](https://developers.cloudflare.com/workers/platform/limits/) for Functions and Workers together, for the whole account and so for all restaurants. They start again at 05:30 India time (00:00 UTC). [Files that need no Function are free and unlimited](https://developers.cloudflare.com/pages/functions/pricing/).
- One `/api` request runs a Function and then the Worker. Cloudflare says this counts once on the paid plan and does not say so for the free one. **Not known: it may count twice, which would leave 50,000.** Step A10 in `docs/LAUNCH.md` finds out.
- [One rate limiting rule for a domain](https://developers.cloudflare.com/waf/rate-limiting-rules/): by path only, counted for each address over 10 seconds, blocking for 10 seconds. What it blocks never reaches a Function, so it costs nothing. It works only for a domain in our own Cloudflare account that goes through Cloudflare's proxy.
- A limit inside the Worker is no help: the request has been counted by then.

## No limit at Cloudflare today

Our addresses belong to a domain in another Cloudflare account (D-005), so the free rule cannot be used. Our server's own limits (`packages/station/public/README.md`) protect the server and the database, but not the daily requests: **one address that sends 100,000 requests can stop `/api` for every restaurant until 05:30.**

What the owner can choose from:

| Choice | Cost | What it does |
|---|---|---|
| Stay as we are | Free | Staff keep working offline and the owner is told (below). QR ordering stops until 05:30, or until the paid plan is turned on |
| Workers Paid | At least $5 a month | 10 million requests a month instead of 100,000 a day, then $0.30 a million. Can be turned on the day it is needed. With the server it goes past the budget of Rs 1,500 |
| A domain of our own, in our account | A yearly fee | Allows the free rule. Also allows the tunnel to serve `/api` without a Function, which would end the daily limit, but that needs work on the sites and a test. Decide before QR codes are printed: they carry the address |

The rule, if we get our own domain: path starts with `/api/`, 300 requests in 10 seconds for one address, block. A lower number would stop a full restaurant on one Wi-Fi. It stops a fast flood only: at just under 300, someone still uses up a day in about an hour. The sites' `pages.dev` addresses would go around the rule, so [redirect them](https://developers.cloudflare.com/pages/how-to/redirect-to-custom-domain/) too.

## When the daily requests run out

**Each of the four sites must be set to "Fail closed"** (`docs/LAUNCH.md`, B11). Cloudflare then answers with an error page, 1027. With "Fail open" it leaves the Function out and sends the app's first page with a 200, also for `/api/health`: the alarm would stay silent, and the public site would say that its privacy page has not been written.

What stops until 05:30: QR ordering, email sign-in, setting up a device, live updates, voids and refunds, the admin panel, and the public site's privacy, terms and refund pages.

What goes on: the apps open, because their files need no Function. A till that is set up treats the error page as "no internet". Staff who used that till in the last 14 days sign in with their PIN, and what they save waits on the till and is sent once when the server answers again (tested in `packages/station/offline/offline.test.ts`, with both kinds of page).

How the owner is told: UptimeRobot asks for `/api/health` on the staff app every 5 minutes, and an error page is an alarm. Cloudflare may also send an email as the limit comes near, but its guides do not promise one, so do not count on it. What to do then is in `docs/LAUNCH.md`, "When the daily requests run out".
