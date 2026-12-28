# Status

Updated 28 December 2026 at 20:25 UTC by Claude (cloud lead). The owner asked Claude to take the lead back; Antigravity has stopped.

**Now:** stage 0 has T-001 to T-015, T-018 to T-023 and T-032 merged: accounts, staff, roles and devices, the dock kit, live updates, offline storage and sync, passing records by QR, activity log, backup, export, the site pages, the launch kit, the admin panel and the frame that shows feature screens. For the features, the contracts between docks (T-030), calls between docks (T-031), Menu records (T-038), menu file reading (T-037), public codes and diner visits (T-035) and the server part of customers (T-036) are merged. `pnpm check` passes on `dev`. The staff app has no sign-in screen yet, and no dock is mounted in the server. The free preview on Cloudflare ran from the owner's Mac with made-up data; nothing is in production.
**Open:** none is ready to merge yet.

- PR #37 (`T-016` signup): the author fixes two limits on signup emails, then its reviewer looks again.
- PR #39 (`T-033` staff sign-in screens): the author fixes five review findings and adds the way to signup, then its reviewer looks again.
- PR #40 (`T-024` legal pages the owner can edit): needs its first review. Whichever of PR #37 and PR #40 merges second makes signup record the terms and privacy versions.
- PR #38 (`T-064` fixes to calls between docks): the Menu test and the follow-ups are done at `a79e7b7`, and its reviewer is looking at the changes. Orders, Tables, Kitchen and QR ordering cannot merge before it.
- PR #41 (`T-048` Orders records): needs its first review. It merges after PR #38.
- Reviews are in the Claude project's files, under `reviews/`. Merge only the exact commit a reviewer approved, once it passes `pnpm check` together with `dev`.

**Broken:** `scripts/release/pages-check.mjs` fails on `dev`, so nothing can be deployed, not even a preview (T-067). The databases are not tested on a Mac.

## What to do first

1. Merge PR #37, PR #39, PR #40 and PR #38 once their reviews approve them. Work may have stopped at a usage limit: wake the authors and reviewers first, and start nothing new until these move.
2. At most 4 builds at once; the owner's limit for all agents together, Antigravity included (D-020). Running: T-052, T-056 and T-067. Next, as places free up: T-017 once stage 0 is merged, T-042, T-039, the T-036 screens, T-060, T-062, T-066, T-061 and T-063. The branches of T-036 screens (`task/T-036-screens`), T-042, T-060, T-061 and T-062 hold only an old claim and no work. Those tasks are open: merge `dev` into the branch and build on it.
3. The features have task files, T-030 to T-066 (D-009). The owner asked for the first five to start now, next to stage 0.

The server needs the setting `FLICKER_JOBS_URL`, the control database as `flicker_jobs`.

## The address (O-3)

Done: the four Pages projects, `flicker-site`, `flicker-app`, `flicker-order` and `flicker-admin`, open over https at their own addresses with one blank page each. The sending domain in Brevo is authenticated.

Still to do: a sender and an API key in Brevo, and the Worker, private link and tunnel, which come with the server. The launch guide is `docs/LAUNCH.md`.

These projects were made by direct upload and cannot be switched to Git builds, so deploy with Wrangler. None of this blocks T-005 to T-015.

## Waiting for the owner

| No. | What | Needed before |
|---|---|---|
| O-1 | See whether Google Cloud billing accepts your payment method. Do not start the free trial yet | A test server |
| O-2 | Save the screens zip to `~/Flicker/start/design/` on the Mac | Screens in T-006 onwards |
| O-5 | Start Meta business and payment gateway verification | Follow-ups, online payment |
| O-6 | Ask a CA about bill number series per device and the service charge wording | Billing |
| O-7 | Pick a pilot cafe | First release |
