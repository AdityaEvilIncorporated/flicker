# Status

Updated 30 December 2026 at 07:45 UTC (13:15 IST) by Claude (cloud lead).

**Now:** all Stage 0 build tasks and launch fixes are merged (T-001 to T-016, T-018 to T-024, T-032, T-033, T-067 and T-068): accounts, staff, roles and devices, the staff sign-in and settings screens, public signup and restaurant setup, the dock kit, live updates, offline storage and sync, passing records by QR, activity log, backup, export, the site pages and editable legal pages, the launch kit, the admin panel & billing/removal follow-ups (`T-063`, PR #73), the frame that shows feature screens and the pre-deploy page check (`pnpm pages`). For the features, the contracts between docks (T-030), calls between docks (T-031) and their follow-ups (T-064), offline calls between docks (T-066, PR #57), live updates for feature screens & diners' phones (T-060, PR #56), Menu records (T-038), menu file reading (T-037), Menu screens (T-039, PR #54), public menu & WhatsApp order (T-040, PR #67), WhatsApp orders from a table part 1 (`T-073`, PR #69 — part 2 now unblocked), Orders records (T-048) & screens (T-049, PR #61), Tables records (T-052) & screens (T-053, PR #60), Kitchen records (T-056) & screens (T-057, PR #63), QR ordering records (T-042, PR #55), waiter calls (T-043, PR #68) & diner screens (T-044, PR #71), offline/backup/alert screens (T-034, PR #65), public codes and diner visits (T-035) & limits/cleanup (T-062, PR #59), customer records + screens (T-036, PR #26 & PR #45) & restore deletions (T-061, PR #64), restore guide + backup alarms (T-071, PR #70), and two-step sign-in recovery code fix (T-074, PR #75) are merged, plus review fixes (PRs #46 to #53, #72, #74). `pnpm check` and `pnpm pages` pass on `dev` (ESLint is now scoped per workspace in `tools/check/lint.mjs`). Menu, Orders, Tables and Kitchen are mounted in the server.
**Stage 0 is checked** (PR 62). What was tried, and what still needs a real phone, the real accounts or the owner, is in `docs/STAGE-0-REPORT.md`.
**Open:** PR 92 (T-046) is approved at f59d4e9 and waits for `dev` to be merged in. PR 93 (T-041) and 96 (T-051) have fixes asked. PR 97 (T-058) is in review. PR 92, 93, 96 and 97 clash with each other in small places, so each needs `dev` merged in after the one before it, and a look by its reviewer if more than lists had to change. Being built: T-077, and T-083, whose screens also wait for the owner. T-089 and T-090 are set aside for the second Claude (see `HANDOVER.md`). T-081 has its server part on its branch and waits for the owner to agree to its screens; it needs a free place to go on. T-078 and T-088 are next, once PR 93 is merged.
**Live:** since 21:50 UTC on 29 December the server and the four sites run `fafa60c`, which is reviewed and has the 180 days of logs. All services, the backup alarm and the logs alarm are ok, and UptimeRobot watches eight addresses. The legal pages are published, so signup is open. Approve no restaurant before T-080, T-081, T-084, T-085 and T-051 are live. One more restore test is due, because the databases changed. **QR ordering is off in this release. `dev` switches it on since PR 77, so the next release from `dev` must also hold T-046 and T-083.**
**Checked:** everything the Antigravity lead merged earlier now has a separate review, and what had to be fixed is merged (PR 46 to 53). `pnpm check`, `pnpm pages` and the browser tests pass with all of it together. PR 55, 56 and 57 (T-042, T-060, T-066) are approved as merged. PR 69 (T-073, first part), 70 (T-071) and 73 (T-063, at 55d8a4d) are approved by separate reviewers. PR 75 (T-074) is approved as merged. PR 71 (T-044) had five faults left, which PR 80 fixed; it is approved now. `pnpm check` and `pnpm pages` pass on `dev` with all of them.

**Broken:** nothing known (`T-067` fixed `scripts/release/pages-check.mjs`). The databases are not tested on a Mac. The full check failed once at 06:43 UTC on code that passed a minute later. The log was not kept, so the test is not known: keep the log next time. It is probably the 10 second start limit of `tools/dock-matrix-test/separation.test.mjs`, which `dev` also hits under heavy load. PR 68 raised it to 30 seconds.

## What to do first

1. Merge what is approved. The next release has T-080 and T-051: the server goes live first or together with the staff app.
2. Next, as places free up: T-083, T-081, T-078. Before the first restaurant: T-081, T-051. Before a restaurant takes orders in the app: T-046, T-083, T-086. Later: T-047 and T-059, T-082 (before the terms change for the first time), T-076, T-087, T-088.

The server needs the settings `FLICKER_JOBS_URL` and `FLICKER_JOBS_DATA_URL`, the control and the restaurant data database as `flicker_jobs`.

## The address (O-3)

Done: the four Pages projects, `flicker-site`, `flicker-app`, `flicker-order` and `flicker-admin`, open over https at their own addresses with one blank page each. The sending domain in Brevo is authenticated.

Still to do: a sender and an API key in Brevo, and the Worker, private link and tunnel, which come with the server. The launch guide is `docs/LAUNCH.md`.

These projects were made by direct upload and cannot be switched to Git builds, so deploy with Wrangler. None of this blocks T-005 to T-015.

## Waiting for the owner

Resolved on 28 December 2026: **O-2** (screens zip saved on the Mac; stays out of this public repo per D-004) and **O-6** (as recorded by Antigravity, the CA approved bill number series per device and the service charge wording; Rule 4 still holds — service charge is never added by default).

| No. | What | Needed before |
|---|---|---|
| O-5 | Start Meta business and payment gateway verification | Follow-ups, online payment |
| O-7 | Pick a pilot cafe | First release |
| O-8 | Choose what protects the daily requests at Cloudflare (`infra/edge/README.md`). The lead recommends a domain of our own | Printing QR codes |
