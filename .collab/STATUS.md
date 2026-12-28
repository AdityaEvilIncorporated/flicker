# Status

Updated 28 December 2026 at 21:52 UTC by Antigravity (lead).

**Now:** stage 0 has T-001 to T-015, T-018 to T-024, T-032 and T-067 merged: accounts, staff, roles and devices, the dock kit, live updates, offline storage and sync, passing records by QR, activity log, backup, export, the site pages and editable legal pages, the launch kit, the admin panel, the frame that shows feature screens and the pre-deploy page check (`pnpm pages`). For the features, the contracts between docks (T-030), calls between docks (T-031) and their follow-ups (T-064), Menu records (T-038), menu file reading (T-037), Orders records (T-048), public codes and diner visits (T-035) and the server part of customers (T-036) are merged. `pnpm check` and `pnpm pages` pass on `dev`. The staff app has no sign-in screen yet, and no dock is mounted in the server. The free preview on Cloudflare ran from the owner's Mac with made-up data; nothing is in production.
**Open:** 4 PRs remain open (all Big, max 4 active subagents):

- PR #39 (`T-033` staff sign-in and settings screens): approved on `1162a3f`, CI green, merging next.
- PR #37 (`T-016` signup and setup): approved on `4a2cc25` (with `T-024` legal versions wired), watching CI.
- PR #43 (`T-052` Tables records): syncing with `dev` + 4 minor fixes.
- PR #44 (`T-056` Kitchen records): under independent review.
- Merge only the exact commit SHA a reviewer approved, once it passes CI together with `dev`.

**Broken:** nothing known (`T-067` fixed `scripts/release/pages-check.mjs`). The databases are not tested on a Mac.

## What to do first

1. Merge PR #39 (`T-033`), then PR #37 (`T-016`) once CI turns green (completes all Stage 0 build tasks and unblocks `T-017`), then finish/merge PR #43 (`T-052`) and PR #44 (`T-056`).
2. At most 4 tasks in parallel (D-020, owner confirmed max 4). After open PRs clear, resume the 5 preserved local worktrees (`T-036-screens`, `T-042`, `T-060`, `T-061`, `T-062`) and `T-017` once stage 0 merges, then `T-066`, `T-039`, `T-034`, `T-063`, `T-049`/`T-053`/`T-057` in batches of at most 4.
3. The features have task files, T-030 to T-067 (D-009). The owner asked for the first five to start now, next to stage 0.

The server needs the setting `FLICKER_JOBS_URL`, the control database as `flicker_jobs`.

## The address (O-3)

Done: the four Pages projects, `flicker-site`, `flicker-app`, `flicker-order` and `flicker-admin`, open over https at their own addresses with one blank page each. The sending domain in Brevo is authenticated.

Still to do: a sender and an API key in Brevo, and the Worker, private link and tunnel, which come with the server. The launch guide is `docs/LAUNCH.md`.

These projects were made by direct upload and cannot be switched to Git builds, so deploy with Wrangler. None of this blocks T-005 to T-015.

## Waiting for the owner

Resolved on 28 December 2026: **O-2** (screens zip saved on the Mac as `stitch_tabula_restaurant_design_system (2).zip`; stays out of this public repo per D-004) and **O-6** (CA approved bill number series per device and the service charge wording; Rule 4 still holds — service charge is never added by default).

| No. | What | Needed before |
|---|---|---|
| O-1 | See whether Google Cloud billing accepts your payment method. Do not start the free trial yet | A test server |
| O-5 | Start Meta business and payment gateway verification | Follow-ups, online payment |
| O-7 | Pick a pilot cafe | First release |
