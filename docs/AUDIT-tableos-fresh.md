# Audit of `tableos-fresh`

Done 28 December 2026 on commit `737dac8`, read-only. Tests ran on a throwaway copy.

## Result

It is a sound, well-tested restaurant till, but it is built differently from Flicker: one app instead of docks, hand-written SQL, and offline billing only in its Windows app. **Carry over the money, tax, receipt and menu-upload code with its tests. Use the rest as a description of correct behaviour and write it new.**

| Check | Result |
|---|---|
| Type check and build | Pass |
| Unit tests (Node 22, Postgres 16) | 408 of 408 pass |
| Acceptance tests | 98 of 98 pass |
| Money, tax, receipt and shared tests on Node 24 | 77 of 77 pass |
| Browser and Windows app tests | Not run here. GitHub's own run on this commit passed |
| Server memory | 114 MB at rest, up to 280 MB during the acceptance tests |

## Where the plan's description was wrong

- **No Kysely.** The database code is SQL text through `pg`. There is no Zod and no Tailwind either.
- **No offline support in the browser.** No service worker, no browser database. Offline billing exists only in the Windows app, on SQLite.
- **The locked acceptance tests cannot run unchanged on Flicker.** They call the old addresses, screens and product title. See D-006.
- **Tax rates are not editable.** 0, 5, 12 and 18% are fixed in the code and in database checks. The 12% rate no longer exists for restaurants.
- **Service charge does nothing.** There is one unused percentage column per restaurant. Do not copy it: a stored percentage invites adding it by default.

## Carry over with tests

| What | From | Notes |
|---|---|---|
| Money formatting and parsing | `src/core/money.ts` | Whole paise only |
| Tax engine | `src/core/tax.ts`, `gst.ts` | GST, VAT, exempt, tax-inclusive, composition, unregistered. Unchanged |
| Golden bills | `src/core/tax-golden.test.ts`, `__golden__/gst-bills.json` | 411 bills. They also compare printed receipts, so the receipt code must move in the same step |
| Golden trading day | `src/api/__golden__/tax-day.json` | Figures carry over; the test that drives them uses old addresses and needs a new driver |
| Receipts and printing | `src/escpos/`, `src/shared/place.ts`, `bill-doc.ts` | 80 mm, network printers, preview |
| India day and financial year | `src/core/clock.ts` | |
| Menu upload | `src/shared/menu-rows.ts`, `src/core/csv.ts`, `xlsx.ts` | Column matching and row checks |
| PIN hashing | `src/core/pin.ts` | |

These import nothing from the server, database or web app, apart from the receipt and money links between themselves.

## Use as a reference, write new

| What | From | What must change |
|---|---|---|
| Restaurant separation | `src/db/tenant.ts`, `003_data_model.sql` | The pattern is right: forced row rules, restaurant set per transaction, a test that finds unprotected tables. But session lookups and sign-in run on the database owner's connection. Flicker needs a narrow role for those |
| Sign-in | `src/server/auth.ts` | Email and password there, email codes here |
| Roles | `src/core/permissions.ts` | Good shape. Managers must be able to edit the menu and staff here |
| PIN tries | `src/services/staff.ts`, `src/core/limiter.ts` | Till sign-in counts safely in the database. Manager approval tries are counted in memory and checked before counting, which lets simultaneous tries through (L-076) |
| Error logging | `src/api/app.ts` | Prints the raw error. Flicker logs a safe summary only (L-039, L-066) |
| Safe retries | `src/api/middleware/idempotency.ts` | Keys last 24 hours. A device offline for longer could save twice, so Flicker uses permanent record ids |
| Applying synced changes once | `src/services/sync.ts` | Each change id is stored in the same transaction as the change. Keep this idea |
| Feature switches | `src/shared/features.ts`, `src/services/features.ts` | Keep the order: emergency stop, approved, switched on, needs. Replace levels and packs with docks |
| Orders | `src/services/orders.ts` | Orders without a table sit on hidden tables there. Here Orders must work without Tables |
| Bill numbers | `src/services/billing.ts` | One series per outlet, already exactly 16 characters (`ABCD/2627/000001`). A series per device needs a shorter format |
| QR ordering | `src/services/qr.ts` | Accept queue recalculates prices on the server. No shared cart, sittings or calls |
| Kitchen, shifts, reports, outlets | `kds.ts`, `shifts.ts`, `reports.ts`, `020_multi_outlet.sql` | See each dock's spec |
| Admin panel | `src/services/control-center.ts`, `onboarding-board.ts` | Pricing by level and pack there, by feature here |

## Leave behind

- The Windows app, SQLite and updater (`src/desktop`, `src/hub`, `tools/updates`), as the plan says. `src/hub` is worth a look when building the Print Helper.
- Google Cloud deploy tool (`tools/go-live`): it targets Cloud Run and Cloud SQL.
- Menu photo reading (`src/services/menu-photo.ts`): needs a paid AI service.
- All screens (`src/web`, about 11,600 lines). Flicker has its own designs.

## Checks the plan asked for in T-001

**Does the server code fit the small VM?** Probably. An `e2-micro` has 1 GB for the server, Postgres and PgBouncer together. The old server's 280 MB peak leaves room, but this was not measured on a real `e2-micro`. Load test before a pilot.

**Payment method.** Not confirmed. Google [takes UPI](https://docs.cloud.google.com/billing/docs/resources/upi-payment-india) from "qualified" organisations in India, after a prepayment of typically ₹500 to ₹1,000. It [accepts Visa and Mastercard debit cards](https://docs.cloud.google.com/billing/docs/how-to/payment-methods), but not ones that need a second check for each payment. Only trying it on the owner's account settles this.

**Address in another Cloudflare account.** The web pages may work: Cloudflare Pages [accepts a subdomain](https://developers.cloudflare.com/pages/platform/custom-domains/) whose domain is managed elsewhere, but its guide does not cover another Cloudflare account. The server connection will not: a tunnel [only serves addresses in its own Cloudflare account](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/dns/). See D-005.
