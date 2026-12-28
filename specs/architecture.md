# Architecture and security

> From `docs/PLAN.md` section 2, word for word. Change the plan and this file together.

**Corrections found in T-001**
- `tableos-fresh` does not use Kysely. It uses hand-written SQL through `pg`. The database code is still rewritten in Drizzle.
- The Cloudflare Tunnel cannot serve an address in `anatomlabs.in` while that domain sits in another Cloudflare account (D-005). The next section replaces the plan's address setup.

## How browsers reach the server

Checked against Cloudflare's guides on 28 December 2026. Not yet proven with a real page.

- `$BASE`, `app.$BASE`, `order.$BASE` and `admin.$BASE` are four Pages projects in Flicker's account. Each address is first added as a custom domain there, then gets one DNS-only CNAME in Soma's zone. The other order gives error 522.
- Browsers call `/api/*` on the address they are already on. The path is: Pages Function, service binding, a small Worker, Workers VPC, tunnel, server. Workers VPC is in beta. The tunnel must use QUIC (L-081).
- The free plan allows 100,000 Function and Worker requests a day for the whole account, reset at 05:30 India time. Limit Functions to `/api/*` with `_routes.json`. Use one long live-updates connection, never polling.
- Fallback if that is outgrown: a DNS record straight to the server with its own certificate. It exposes the server, so ask the owner first.
- Browsers treat Flicker and Soma as the same site. Cookies use the `__Host-` prefix and no `Domain`. Every change checks the exact `Origin`; `SameSite` alone is not enough.
- Email is sent from `mail.$BASE`, because a name with a CNAME cannot also hold TXT records.

The stack is the one Soma ran live. **No Supabase.** Flicker has its own accounts and billing.

| Part | Choice |
|---|---|
| Language | TypeScript, pnpm, React with Vite and Tailwind |
| API | Hono on our own Node 24 server, one Google `e2-micro` VM in Mumbai |
| Database | PostgreSQL 16 and PgBouncer on the same VM, Drizzle, row-level security |
| Accounts and data | Two databases: control (logins, restaurants) and restaurant data |
| Sign-in | Better Auth (email codes; authenticator app for admins), plus staff PINs |
| Web pages | Cloudflare Pages; Cloudflare Tunnel to the server |
| Live updates | The server's own event hub, numbering events from the clock (L-089) |
| Backups | Encrypted, every 6 hours, to a separate Google Storage bucket |
| Email / alarm | Brevo / UptimeRobot |
| Test site | Made-up data only, on free tiers as Soma did (Aiven Postgres) |
| Tests | Zod, Vitest, Playwright; GitHub checks |
| Offline | Browser storage and service worker |

`tableos-fresh` uses Kysely, so its database code is rewritten in Drizzle. Money calculations and golden bill tests carry over unchanged.

**Separate accounts:** new Google billing, Cloudflare, Brevo and UptimeRobot for Flicker. Nothing runs on Soma's server, database or credit. Check at signup that the new Google billing account accepts the owner's payment method before building on it. Do not expect a free trial credit.

Addresses: `$BASE` (site, signup), `app.$BASE`, `order.$BASE` (diners), `admin.$BASE`. Do not use `api.anatomlabs.in`; it belongs to Soma. Fix addresses before printing any QR.

Budget: at most ₹1,000 to 1,500 a month, free where possible. No credit card. Ask before anything paid. The VM is about ₹900 a month before 18% GST, plus small backup storage; start it only when a pilot is near. Develop locally until then. An `e2-micro` passed Soma's test for only 2 clinics, so load test with restaurant traffic; `e2-small` costs about ₹800 more and goes past the budget. A budget alert only emails. Not free: automatic WhatsApp, payment gateway fees, SMS codes, code signing.

DNS for `anatomlabs.in` stays in Soma's Cloudflare account. Attach each Flicker address as a custom domain in Flicker's Pages project, then add its CNAME in that zone. Cross-account setups can fail with error 1014, so prove it with one blank page in T-001. The domain must be renewed; printed QRs depend on it.

The Windows app and SQLite are not part of this build. Keep that code as it is in `tableos-fresh`.

### Folders

```
apps/       web, order, admin, site, api    thin shells that load docks
packages/   station, dock-sdk, schemas, db, ui, config
docks/<id>/ manifest.ts, api/, ui/, db/, tests/, README.md
tools/      create-dock, manifest-lint, dock-matrix-test
helper/     print helper
specs/      one short file per dock, plus base and admin
design/     screens from Stitch, one folder per dock
.collab/    STATUS, BOARD, DECISIONS, LESSONS, tasks/
```

### What each dock declares

Id, number, screens; tables (`dk_<id>_*` with `tenant_id`); capabilities provided and required; events sent and consumed (ids, no personal data; repeats ignored); settings with defaults; setup questions (three at most); offline and QR behaviour; behaviour alone and when switched off.

The event outbox needs a running dispatcher with a test. It does not run by itself.

### Security (most important)

- The server takes the restaurant from the signed-in session, never from the browser.
- The database blocks other restaurants' rows; the app's database user cannot bypass this. The same separation covers files, exports, reports, live updates, caches and offline storage.
- Every new dock must pass the two-restaurant isolation test before merging.
- A diner visiting two restaurants has two separate records.
- Two-step sign-in for AnatomLabs, offered to owners. PIN lockout, idle lock (5 minutes default, editable), lost-device removal, request limits.
- Gateway and WhatsApp secrets encrypted, never sent to browsers. No phone numbers or payment data in logs. Uploads checked.
- Before launch: hostile cross-restaurant tests, an independent review if affordable, a breach plan, and legal advice on India's data protection rules.
