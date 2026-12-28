# Status

Updated 28 December 2026 by Antigravity (lead).

**Now:** stage 0 has T-001 to T-011, T-013, T-014, T-018 to T-023 and T-032 merged: accounts, staff, roles and devices, the dock kit, live updates, offline storage and sync, activity log, backup, export, the site pages, the launch kit and the frame that shows feature screens. For the features, the contracts between docks (T-030), calls between docks (T-031), menu file reading (T-037), public codes and diner visits (T-035) and the server part of customers (T-036) are merged. `pnpm check` passes on `dev`. The staff app has no sign-in screen yet, and no dock is mounted in the server. The free preview on Cloudflare ran from the owner's Mac with made-up data; nothing is in production.
**Open:** PR #33 (`T-015` admin panel) is fixing review findings and resolving a merge conflict in `apps/api/src/app.ts`. PR #35 (`T-012` QR send and scan) is being reviewed.
**Broken:** nothing known. The databases are not tested on a Mac.

## What to do first

1. Review and merge PR #35 (`T-012`) and PR #33 (`T-015`), then auto-chain `T-034`, `T-016`, and `T-063`.
2. Scaled to 12 parallel build sessions at the owner's request (full `pnpm check` / Playwright runs serialized with `flock /tmp/flicker-check.lock`): `T-012` fixes, `T-015` fixes, `T-033`, `T-038`, `T-042`, `T-048`, `T-052`, `T-056`, `T-060`, `T-061`, `T-062`, and `T-036` screens. Next as dependencies merge: `T-034`, `T-016`, `T-063`, `T-039`/`T-040`, `T-043`/`T-044`, `T-049`/`T-050`, `T-053`/`T-054`, `T-057`; `T-024` waits on owner approval of its undrawn edit screen.
3. The features have task files, T-030 to T-063 (D-009). The owner asked for the first five to start now, next to stage 0.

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
