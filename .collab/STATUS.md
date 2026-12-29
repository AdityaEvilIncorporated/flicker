# Status

Updated 29 December 2026 at 05:33 UTC by Antigravity (lead).

**Now:** all Stage 0 build tasks and launch fixes are merged (T-001 to T-016, T-018 to T-024, T-032, T-033, T-067 and T-068): accounts, staff, roles and devices, the staff sign-in and settings screens, public signup and restaurant setup, the dock kit, live updates, offline storage and sync, passing records by QR, activity log, backup, export, the site pages and editable legal pages, the launch kit, the admin panel, the frame that shows feature screens and the pre-deploy page check (`pnpm pages`). `T-017` (Stage 0 check) is claimed and nearly PR-ready on `origin/task/T-017`. For the features, the contracts between docks (T-030), calls between docks (T-031) and their follow-ups (T-064), Menu records (T-038), menu file reading (T-037), Menu screens (T-039, PR #54), Orders records (T-048), Tables records (T-052), Kitchen records (T-056), public codes and diner visits (T-035) and customer records + screens (T-036, PR #26 & PR #45) are merged, plus review fixes (PRs #46 to #53). `pnpm check` and `pnpm pages` pass on `dev` (ESLint is now scoped per workspace in `tools/check/lint.mjs`). No dock is mounted in the server yet. The free preview on Cloudflare ran from the owner's Mac with made-up data; nothing is in production.
**Open:** 3 PRs in independent review (all CI green, mergeable): PR #55 (`T-042` QR ordering records), PR #56 (`T-060` live updates), and PR #57 (`T-066` offline calls between docks). 1 claimed: `T-017` (Stage 0 check). `T-049` and `T-053` reopened (no branches pushed after >30 min per D-020).
**Checked:** everything the Antigravity lead merged earlier now has a separate review, and what had to be fixed is merged (PR 46 to 53). `pnpm check`, `pnpm pages` and the browser tests pass with all of it together.

**Broken:** nothing known (`T-067` fixed `scripts/release/pages-check.mjs`). The databases are not tested on a Mac.

## What to do first

1. Complete independent reviews and merge PR #57 (`T-066`), PR #55 (`T-042`), and PR #56 (`T-060`) into `dev`.
2. Finish, review, and merge `T-017` (Stage 0 check) from `origin/task/T-017` (`04355ad`).
3. Launch next wave (max 4 parallel, D-020): `T-049`, `T-053`, `T-057`, and `T-061`/`T-062` (resuming preserved local worktrees), plus `T-034` and `T-063`.

The server needs the setting `FLICKER_JOBS_URL`, the control database as `flicker_jobs`.

## The address (O-3)

Done: the four Pages projects, `flicker-site`, `flicker-app`, `flicker-order` and `flicker-admin`, open over https at their own addresses with one blank page each. The sending domain in Brevo is authenticated.

Still to do: a sender and an API key in Brevo, and the Worker, private link and tunnel, which come with the server. The launch guide is `docs/LAUNCH.md`.

These projects were made by direct upload and cannot be switched to Git builds, so deploy with Wrangler. None of this blocks T-005 to T-015.

## Waiting for the owner

Resolved on 28 December 2026: **O-2** (screens zip saved on the Mac; stays out of this public repo per D-004) and **O-6** (as recorded by Antigravity, the CA approved bill number series per device and the service charge wording; Rule 4 still holds — service charge is never added by default).

| No. | What | Needed before |
|---|---|---|
| O-1 | See whether Google Cloud billing accepts your payment method. The free trial can start now | A test server |
| O-5 | Start Meta business and payment gateway verification | Follow-ups, online payment |
| O-7 | Pick a pilot cafe | First release |
