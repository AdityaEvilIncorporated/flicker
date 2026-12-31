# Status

Updated 31 December 2026, 06:00 IST, by Claude (cloud lead). The work goes on. Start with the first section of `HANDOVER.md`.

**Now:** all Stage 0 build tasks and launch fixes are merged (T-001 to T-016, T-018 to T-024, T-032, T-033, T-067 and T-068): accounts, staff, roles and devices, the staff sign-in and settings screens, public signup and restaurant setup, the dock kit, live updates, offline storage and sync, passing records by QR, activity log, backup, export, the site pages and editable legal pages, the launch kit, the admin panel & billing/removal follow-ups (`T-063`, PR #73), the frame that shows feature screens and the pre-deploy page check (`pnpm pages`). For the features, the contracts between docks (T-030), calls between docks (T-031) and their follow-ups (T-064), offline calls between docks (T-066, PR #57), live updates for feature screens & diners' phones (T-060, PR #56), Menu records (T-038), menu file reading (T-037), Menu screens (T-039, PR #54), public menu & WhatsApp order (T-040, PR #67), WhatsApp orders from a table part 1 (`T-073`, PR #69 — part 2 now unblocked), Orders records (T-048) & screens (T-049, PR #61), Tables records (T-052) & screens (T-053, PR #60), Kitchen records (T-056) & screens (T-057, PR #63), QR ordering records (T-042, PR #55), waiter calls (T-043, PR #68) & diner screens (T-044, PR #71), offline/backup/alert screens (T-034, PR #65), public codes and diner visits (T-035) & limits/cleanup (T-062, PR #59), customer records + screens (T-036, PR #26 & PR #45) & restore deletions (T-061, PR #64), restore guide + backup alarms (T-071, PR #70), and two-step sign-in recovery code fix (T-074, PR #75) are merged, plus review fixes (PRs #46 to #53, #72, #74). `pnpm check` and `pnpm pages` pass on `dev` (ESLint is now scoped per workspace in `tools/check/lint.mjs`). Menu, Orders, Tables and Kitchen are mounted in the server.
**Stage 0 is checked** (PR 62). What was tried, and what still needs a real phone, the real accounts or the owner, is in `docs/STAGE-0-REPORT.md`.
**Open:** `v1.1.0` (`c18c688`) is on `main` and tagged, and waits for the owner to install it. PR 126 (T-111) and 127 (one test) are in review. T-059, T-096 and T-102 are next or being built. **On the live site a restore ends with "Do not use this copy", although the backup is whole;** `v1.1.0` fixes it. `dev` is ahead of the live version by terms and prices accepted before use (PR 117), billing screens (108), limits (114), the menu look (115), paying us through Razorpay with test keys only (116, 118), slips to the printer (113), the setup cost (112) and simpler roles (119). PR 121 fixed that one order could be billed twice without internet (T-113).
**Live:** version one, `ba5ca39` (tag `v1.0.0`), on the server and the four sites, healthy, with ordering in the app off for everyone. Tried on a local copy with a made-up cafe: what it found is T-110 to T-112. Not tried: roles on the live site, offline on real phones, printing, a restore of a backup.
**Checked:** everything the Antigravity lead merged earlier now has a separate review, and what had to be fixed is merged (PR 46 to 53). `pnpm check`, `pnpm pages` and the browser tests pass with all of it together. PR 55, 56 and 57 (T-042, T-060, T-066) are approved as merged. PR 69 (T-073, first part), 70 (T-071) and 73 (T-063, at 55d8a4d) are approved by separate reviewers. PR 75 (T-074) is approved as merged. PR 71 (T-044) had five faults left, which PR 80 fixed; it is approved now. `pnpm check` and `pnpm pages` pass on `dev` with all of them.

**Broken:** nothing known (`T-067` fixed `scripts/release/pages-check.mjs`). The databases are not tested on a Mac. The full check failed once at 06:43 UTC on code that passed a minute later. The log was not kept, so the test is not known: keep the log next time. It is probably the 10 second start limit of `tools/dock-matrix-test/separation.test.mjs`, which `dev` also hits under heavy load. PR 68 raised it to 30 seconds.

## What to do first

1. PR 119, then every check on `dev`, then the next version goes live: `HANDOVER.md`, part 1.
2. T-106 (its branch), T-110, T-111, T-112, T-087, then T-059 (all first docks together). Then T-102, T-103, T-105, T-096. T-076 waits for the owner.
3. A stamp on the punch card is for one bill, not one order, as the plan says.

The server needs the settings `FLICKER_JOBS_URL` and `FLICKER_JOBS_DATA_URL`, the control and the restaurant data database as `flicker_jobs`.

## The address (O-3)

Done: the four Pages projects, `flicker-site`, `flicker-app`, `flicker-order` and `flicker-admin`, open over https at their own addresses with one blank page each. The sending domain in Brevo is authenticated.

Still to do: a sender and an API key in Brevo, and the Worker, private link and tunnel, which come with the server. The launch guide is `docs/LAUNCH.md`.

These projects were made by direct upload and cannot be switched to Git builds, so deploy with Wrangler. None of this blocks T-005 to T-015.

## Waiting for the owner

Resolved on 28 December 2026: **O-2** (screens zip saved on the Mac; stays out of this public repo per D-004) and **O-6** (as recorded by Antigravity, the CA approved bill number series per device and the service charge wording; Rule 4 still holds — service charge is never added by default).

| No. | What | Needed before |
|---|---|---|
| O-5 | Restaurants paying us: the service's test keys in the vault, then a try, then live keys and "Take real money" | Online payment |
| O-8 | Choose what protects the daily requests at Cloudflare (`infra/edge/README.md`). The lead recommends a domain of our own | Printing QR codes |
| O-9 | The live restaurant's owner agrees to the terms and price after the next install, or it stays stopped | Next version |
| O-10 | Tries on real phones, each role on the live site, and a restore of a backup | Ordering in the app (D-032) |
| O-11 | A trial begins at the approval, not when the owner agrees, so an owner who agrees late loses days. Leave it, or begin it at the yes? | Nothing, a choice |
