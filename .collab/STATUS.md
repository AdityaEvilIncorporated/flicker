# Status

Updated 29 December 2026 at 11:50 UTC by Claude (cloud lead).

**Now:** all Stage 0 build tasks and launch fixes are merged (T-001 to T-016, T-018 to T-024, T-032, T-033, T-067 and T-068): accounts, staff, roles and devices, the staff sign-in and settings screens, public signup and restaurant setup, the dock kit, live updates, offline storage and sync, passing records by QR, activity log, backup, export, the site pages and editable legal pages, the launch kit, the admin panel, the frame that shows feature screens and the pre-deploy page check (`pnpm pages`). For the features, the contracts between docks (T-030), calls between docks (T-031) and their follow-ups (T-064), offline calls between docks (T-066, PR #57), live updates for feature screens & diners' phones (T-060, PR #56), Menu records (T-038), menu file reading (T-037), Menu screens (T-039, PR #54), Orders records (T-048), Tables records (T-052), Kitchen records (T-056), QR ordering records (T-042, PR #55), public codes and diner visits (T-035) and customer records + screens (T-036, PR #26 & PR #45) are merged, plus review fixes (PRs #46 to #53). `pnpm check` and `pnpm pages` pass on `dev` (ESLint is now scoped per workspace in `tools/check/lint.mjs`). Menu is mounted in the server (PR 54); so are Tables (PR 60) and Kitchen (PR 63); T-049 mounts Orders. The free preview on Cloudflare ran from the owner's Mac with made-up data; nothing is in production.
**Stage 0 is checked** (PR 62). What was tried, and what still needs a real phone, the real accounts or the owner, is in `docs/STAGE-0-REPORT.md`.
**Open:** in review are PR 61 (T-049), 69 (T-073), 70 (T-071) and 71 (T-044). Being built: T-063, T-045 and T-054; T-074 has the fourth place. PR 61 is approved and waits for its merge with `dev`; PR 72 (the public name in tabs and the installed app) is in review.
**Live:** the server and the four sites are public since 11:38 UTC, from 30b3e3c. The legal pages are not to be published, which opens signup, before T-074 is merged and released.
**Checked:** everything the Antigravity lead merged earlier now has a separate review, and what had to be fixed is merged (PR 46 to 53). `pnpm check`, `pnpm pages` and the browser tests pass with all of it together. PR 55, 56 and 57 (T-042, T-060, T-066) are approved as merged.

**Broken:** two-step sign-in can lose the recovery codes page (T-074). Otherwise nothing known (`T-067` fixed `scripts/release/pages-check.mjs`). The databases are not tested on a Mac. The full check failed once at 06:43 UTC on code that passed a minute later. The log was not kept, so the test is not known: keep the log next time. It is probably the 10 second start limit of `tools/dock-matrix-test/separation.test.mjs`, which `dev` also hits under heavy load. PR 68 raised it to 30 seconds.

## What to do first

1. Merge what is approved, only after reading both the local full check and the one on GitHub.
2. Next, as places free up: T-069, T-050, T-070 (once PR 70 is merged), T-072, T-046.

The server needs the settings `FLICKER_JOBS_URL` and `FLICKER_JOBS_DATA_URL`, the control and the restaurant data database as `flicker_jobs`.

## The address (O-3)

Done: the four Pages projects, `flicker-site`, `flicker-app`, `flicker-order` and `flicker-admin`, open over https at their own addresses with one blank page each. The sending domain in Brevo is authenticated.

Still to do: a sender and an API key in Brevo, and the Worker, private link and tunnel, which come with the server. The launch guide is `docs/LAUNCH.md`.

These projects were made by direct upload and cannot be switched to Git builds, so deploy with Wrangler. None of this blocks T-005 to T-015.

## Waiting for the owner

Resolved on 28 December 2026: **O-2** (screens zip saved on the Mac; stays out of this public repo per D-004) and **O-6** (as recorded by Antigravity, the CA approved bill number series per device and the service charge wording; Rule 4 still holds — service charge is never added by default).

| No. | What | Needed before |
|---|---|---|
| O-1 | Finish starting the Google Cloud free trial: it takes UPI, but the form is still at step 1 of 2. The budget alert and the server come after | A test server |
| O-5 | Start Meta business and payment gateway verification | Follow-ups, online payment |
| O-7 | Pick a pilot cafe | First release |
| O-8 | Choose what protects the daily requests at Cloudflare (`infra/edge/README.md`). The lead recommends a domain of our own | Printing QR codes |
