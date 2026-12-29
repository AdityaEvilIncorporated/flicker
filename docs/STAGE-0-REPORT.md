# Stage 0 Check Report (T-017)

**Date:** 29 December 2026
**Branch:** `task/T-017`
**Verdict:** Base software checks pass. **Do not deploy to real restaurants yet** until the launch-script defects below are fixed and the owner completes the physical-hardware and cloud-VM checks.

## 1. Roles Tested in a Browser

All Playwright suites ran in headless Chromium against real built apps and real throwaway PostgreSQL 16 databases (non-superuser roles). Screenshots were written under ignored `test-results/` folders (not committed to git). Note: Playwright clears `apps/web/test-results/` between separate config invocations, so `apps/web/test-results/stage0/signup/` (10 PNGs) and `apps/admin/test-results/stage0/admin/` (44 PNGs) remain on disk after the full sequence; `base`, `docks`, `stage0` site/diner, and `stage0-offline` screenshots were produced during their runs.

| Role | Suite(s) | Result | Coverage |
|---|---|---|---|
| Superadmin | `apps/admin/e2e/admin.spec.ts`, `apps/web/e2e/signup/signup.spec.ts` | Pass (5/5 admin, 1/1 signup) | Email OTP + TOTP authenticator, prices, request review/question/approve, restaurant features, private data visit with reason, history, team, site page editor/preview/history/publish/rollback, emergency feature stop |
| Admin (with approve rights) | `apps/admin/e2e/admin.spec.ts` | Pass | Restricted to assigned restaurants, set prices only, trial cap, blocked from Team/Site/Prices edit |
| Admin (view/recommend only) | `apps/admin/e2e/admin.spec.ts` | Pass | Assigned restaurants only, recommend suspend, revoked access takes effect on next load |
| Owner (email + PIN + signup) | `base.spec.ts`, `docks.spec.ts`, `signup.spec.ts` | Pass (6/6 docks, 1/1 signup) | Full signup/verify/pick features/wait/question/answer/approve/setup, 2-step sign-in & recovery codes, forgotten owner PIN, device setup/removal, multi-restaurant switch, data-retained dock disable/stop |
| Manager | `base.spec.ts` | Pass | Manages roles below only, no Security entry, offline unlock & back-online re-auth |
| Cashier | `base.spec.ts`, `offline.spec.ts`, `signin.spec.ts`, `qr.spec.ts`, `stage0-offline.spec.ts` | Pass | Restricted settings/403 API checks, offline save/reopen/sync, full-disk `STORAGE_FULL`, QR camera transfer |
| Staff (Waiter & Kitchen) | `base.spec.ts`, `docks.spec.ts` | Pass | Kitchen lands on own screen, waiter/kitchen blocked from owner/manager screens & API (`403`/`401`), PIN change |
| Diner | `apps/web/e2e/stage0.spec.ts` (new) | Pass (2/2) | `apps/order` empty (`Scan the code`) and unknown hash routes under strict CSP, 360px/1366px, light/dark, WCAG 2.2 AA |

Minor visual note observed in `apps/web/test-results/stage0/signup/10-home.png`: the active teal bar above the bottom navigation `Home` tab appears slightly left-offset inside its half-width cell. No functional impact; flagged for a future UI polish task.

## 2. Hostile Cross-Restaurant Isolation

New test suite `apps/api/src/stage0-isolation.test.ts` (6 tests, real Postgres 16 with non-superuser roles, `helloDock`, `menuDock`, synthetic `shop` sync dock, `customers`, `export`, `live`, `offline`, `admin`, `diners`, `signup`):

- **API:** Spoofed `tenantId` / `tenant_id` in query strings, JSON bodies, and `x-tenant-id` / `x-restaurant-id` headers never leak or mutate another tenant's notes, staff, devices, or customers (`404`/`400`/empty; matching positive checks for tenant B pass). `POST /api/auth/select-tenant` into another tenant returns `403`. Owners, managers, waiters, and strangers receive `401`/`403` on all `/api/admin/*` routes.
- **Files (menu photos):** Tenant A (`owner`, `manager`, `waiter`) receives `404` on tenant B's photo even with spoofed headers/query; strangers receive `401`. Traversal/malformed IDs return `400`/`404`. HTML disguised as `image/jpeg` returns `400`, wrong `Content-Type` returns `415`, oversized (>60 KiB) returns `413`. Legitimate reads return `Cache-Control: private, max-age=31536000, immutable`, `Content-Security-Policy: default-src 'none'; sandbox`, and `X-Content-Type-Options: nosniff`.
- **Exports (`POST /api/export`):** Zip for tenant A contains A's note and `photos/<aPhotoId>.jpeg`, and zero IDs, emails, names, phone numbers, notes, or photo filenames from tenant B, even with spoofed `tenantId` in query/body/headers. Non-owners (`manager`, `waiter`) get `403`; strangers get `401`.
- **Live updates (`GET /api/live`):** Spoofed `x-tenant-id` and `?tenantId=` do not cross tenants. Replaying tenant A's `Last-Event-ID` as tenant B emits `event: reload` and zero notices from A. Unauthenticated callers get `401`.
- **Offline sync (server + browser):**
  - Server (`stage0-isolation.test.ts`): `/api/offline/start` returns distinct `storeKey` per tenant and ignores spoofed `tenantId`/`deviceId`/`x-tenant-id`. Sending B's `tenantId` to `/api/sync` returns `409`. Replaying B's pass under A's tenant is refused. Reusing B's `record.id` saves cleanly in A's own `(tenant_id, id)` namespace without touching B. Unauthenticated callers get `401`.
  - Browser (`stage0-offline.spec.ts`): Inspecting raw IndexedDB (`flicker-offline`) directly confirms `outbox`, `people`, and `copies` hold AES-GCM ciphertext only (no plaintext item marker, staff name, or PIN). After switching the same browser profile to restaurant B while A's row remains unsent, B sees zero records and zero staff from A, and syncing sends nothing across tenants.

## 3. Offline Full Disk (T-011) & Slow-Phone Public Site (T-016)

- **Offline full disk (`apps/web/e2e/stage0-offline.spec.ts`):** Simulated `QuotaExceededError` on `IDBObjectStore.prototype.add` and `put` in Chromium. New `save()` rejects with `STORAGE_FULL`; 2 previously queued offline records remain intact (`waiting: 2`). After restoring quota and reconnecting, the server receives exactly `['before-full-1', 'before-full-2']` (never `'during-full'`, zero duplicates), and subsequent saves sync normally.
- **Public site on a slow phone (`apps/web/e2e/stage0.spec.ts`):** Served built `apps/site/dist` with exact strict no-script CSP from `scripts/release/edge.mjs` (`default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self' data:; manifest-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`). Throttled via CDP Slow 3G (400 ms RTT, 400 kbps down/up) + 4× CPU throttling at `360×800`:

| Route | Load time (Slow 3G) | Transferred bytes | `<script>` tags / JS requests |
|---|---:|---:|---:|
| `/` | 2,464 ms | 71,285 B | 0 / 0 |
| `/features` | 2,374 ms | 73,557 B | 0 / 0 |
| `/demo` | 2,396 ms | 62,894 B | 0 / 0 |
| `/pricing` | 1,388 ms | 33,145 B | 0 / 0 |
| `/about` | 2,401 ms | 62,293 B | 0 / 0 |
| `/contact` | 2,359 ms | 64,144 B | 0 / 0 |
| `/help` | 2,360 ms | 65,467 B | 0 / 0 |
| `/privacy` | 2,406 ms | 59,993 B | 0 / 0 |
| `/terms` | 1,400 ms | 30,758 B | 0 / 0 |
| `/refunds` | 1,397 ms | 30,746 B | 0 / 0 |
| `/maintenance` | 2,402 ms | 60,800 B | 0 / 0 |

`/does-not-exist` returned HTTP `404` with zero unexpected console/page/CSP errors. All 11 routes passed WCAG 2.2 AA (light & dark), zero horizontal overflow at `360px` and `1366px`, and keyboard `Tab` traversal.

## 4. Accessibility & Keyboard Checks

- Automated `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`) passed with zero violations across:
  - `apps/web` gallery/overlays, staff/owner/manager/cashier/waiter/kitchen base screens, dock screens, signup flow (light & dark, `360px` & `1366px`)
  - `apps/admin` all admin pages (light & dark, `360px` & `1366px`)
  - `apps/site` all 11 routes + 404 (light & dark, `360px` & `1366px`)
  - `apps/order` empty and unknown routes (light & dark, `360px` & `1366px`)
- Keyboard checks passed: tabs (`ArrowRight`), PIN pad typing + `Enter`, dialog `Escape` + focus restoration (`apps/web/e2e/ui.spec.ts`), and `Tab` focus movement on the public site (`apps/web/e2e/stage0.spec.ts`).
- Touch targets (`≥ 48px`) passed across `ui.spec.ts`, `base.spec.ts`, and `admin.spec.ts`.

## 5. Setup Guide Audit (`docs/LAUNCH.md` vs codebase)

Checked `bash -n` / `sh -n` on `infra/cloud/create.sh`, `infra/server/setup.sh`, `infra/server/flicker.sh`, `scripts/release/server.sh`, and `scripts/secret.sh` (all syntax OK), and walked through env vars, paths, and commands step by step.

### Defects & gaps found (fix before production launch)

1. **Bug — `BREVO_SENDER_NAME` rejects spaces (`infra/server/flicker.sh:89`, `scripts/release/server.sh:42`):**
   - `server.sh settings` passes `BREVO_SENDER_NAME=$SITE_NAME` directly.
   - `flicker.sh` validates every value against `^[A-Za-z0-9._:/,@+=-]+$`, which excludes spaces.
   - **Repro:** Set `SITE_NAME="My Cafe"` and run `server.sh settings` (or pipe `BREVO_SENDER_NAME=My Cafe` to `flicker settings`). Fails with `The value of BREVO_SENDER_NAME is empty or has a character that is not allowed`.
   - **Fix:** Either allow safe spaces inside `BREVO_SENDER_NAME` (without shell metacharacters, quoting safely in `api.env`) or document a single-token sender name constraint.
2. **Doc gap — `flicker/public` vault item missing from `docs/LAUNCH.md` Part B:**
   - `scripts/release/server.sh:35` reads `flicker/public` and prepends `https://` / `https://app.` / `https://order.` / `https://admin.`. Part B never instructs saving `flicker/public` or states that it must be a bare hostname (no `https://` or trailing slash).
3. **Outdated doc — `infra/backup/README.md`:**
   - Line 19 still mentions `PgBouncer` ("not through PgBouncer"), though `D-012` launched without PgBouncer.
   - Line 35 says "Set the roles' passwords from the vault", whereas `infra/server/pg_hba.conf` uses Unix-socket peer auth with no passwords.
   - Line 12 invokes `scripts/secret.sh` without `sh` (it does have `+x`, so both work, though `docs/LAUNCH.md` uses `sh scripts/secret.sh`), and does not print the exact `put flicker/backup-public-key` command.
   - Line 5 still says backup scripts have not run on a real server yet (still true for GCP + real bucket).
4. **Minor doc omissions in `docs/LAUNCH.md`:**
   - Step A4 (`preview-api.mjs`) does not show passing `FLICKER_ALLOWED_ORIGINS`, `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, and `BREVO_SENDER_NAME` explicitly, nor that `NODE_ENV=production` is forced inside `preview-api.mjs` (HTTPS preview origins required).
   - Step A5 omits the four exact Cloudflare Pages project names (`flicker-site`, `flicker-app`, `flicker-order`, `flicker-admin` from `scripts/release/edge.mjs:31-36`).
   - Step A6 does not mention `edge.mjs preview` calls `refuseUnsaved()` (requires a clean git tree).
   - Part B notes `gcloud compute instances set-machine-type` without full flags (`flicker --project "$FLICKER_PROJECT" --zone asia-south1-a --machine-type e2-micro`).
   - Part C step 9 expects `"Last backup" must say success`; actual output format from `flicker.sh:245` is `Last backup: <timestamp> (success)`.
   - `infra/cloud/create.sh` uses an ephemeral external IPv4 (no reserved static IP). Outbound Cloudflare Tunnel does not require a static IP, and Google Cloud still bills in-use ephemeral IPv4 (~$3.65/mo), so cost estimate remains valid.

### Verified matches

- `apps/api/src/server.ts` env vars match `flicker.sh` `API_NAMES` and `infra/server/systemd/flicker-api.service` (`PORT=3000`, socket URLs, `NODE_OPTIONS=--max-old-space-size=256`, `MemoryMax=450M`).
- `infra/server/flicker.sh` DB URLs match `packages/db/src/cli.ts` and `infra/backup/src/cli.ts`.
- `infra/server/systemd/flicker-backup.service` paths match `scripts/release/pack.mjs` outputs (`infra/backup/src/cli.mjs` and `infra/server/copy-backup.mjs`).
- `wrangler@4.177.0` matches between `docs/LAUNCH.md` and `scripts/release/edge.mjs`.
- `NODE_VERSION=24.24.0` in `infra/server/setup.sh` matches the repo Node 24 toolchain.
- `docs/LAUNCH.md` A8 (`remaining` starts at `119`) matches `DEFAULT_LIMIT = 120` in `packages/station/src/rate-limit.ts`.
- `docs/LAUNCH.md` C8 labels (`Home`, `Public site`, `Edit`, `Business details`, `Privacy policy`, `Terms of service`, `Refund policy`, `Publish`, `Publish now`) match `apps/admin/src/pages/Home.tsx` and `Site.tsx`.
- `docs/LAUNCH.md` C11 routes (`/api/health`, `/api/health/faults`, `/`, `/privacy`, `/terms`, `/refunds`) exist in `apps/api/src/app.ts`, `apps/api/src/health.ts`, and `apps/site/src/pages.tsx`.

## 6. Load Test Plan

Written in `docs/LOAD-TEST-PLAN.md`, sized to `e2-micro` (1 GB RAM + 1 GB swap, `max_connections = 40`, `MemoryMax=450M` API / `150M` tunnel / `300M` backup) with 8 scenarios, monitoring commands, SLO pass/fail thresholds, and a sizing matrix for the day-80 decision.

## 7. Still Requires Physical Hardware / Owner Action

These items **cannot** be signed off from a Linux VM and headless Chromium:

1. **Real Android & iPhone check:** open `apps/site` on a real phone over mobile data, verify font rendering, scrolling, tap feel, and installable PWA behavior for `apps/web`.
2. **Real Safari (iOS & macOS):** verify service worker cold-start offline launch, IndexedDB persistence / 7-day eviction handling, camera QR scanning permissions, and cookie handling (`__Host-` + `SameSite`).
3. **Physical screen reader:** test key flows with VoiceOver (iOS/macOS) and TalkBack (Android), especially PIN pad entry, dialogs/sheets, live sync badge announcements, and legal pages.
4. **Empty Google Cloud VM & live backup/restore:** run `infra/cloud/create.sh` and `docs/LAUNCH.md` Parts B & C on a fresh Mumbai VM, verify real `copy-backup.mjs` upload to GCS, restore a real encrypted backup on the owner's Mac, and write the private backup key + recovery codes on paper.
5. **Real Brevo email delivery & Cloudflare production tunnel:** verify OTP delivery, `BREVO_SENDER_NAME` (after fixing defect #1 above), and A8/A9 IP-limit checks on Wi-Fi vs phone hotspot on the production addresses.
6. **Load test execution:** run `docs/LOAD-TEST-PLAN.md` during the 90-day trial credit (`e2-medium` first, then `e2-micro` before day 80).
7. **Approved legal pages:** publish `Business details`, `Privacy policy`, `Terms of service`, and `Refund policy` in the admin panel so `smoke.mjs --launch` passes.
