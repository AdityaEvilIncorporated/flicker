# Status

Updated 28 December 2026 by Claude (cloud lead).

**Now:** the base up to staff is merged: skeleton and checks, money/tax/receipt code, shared look, databases, API base, sign-in, staff with PINs, roles and devices, the dock kit with switches, and messages between docks (T-001 to T-010, T-018). `pnpm check` passes on `dev`. The public site pages are built, with the legal pages marked draft (T-020). No app screens yet, no dock is mounted in the server, and nothing is deployed.
**Open:** PR #16 (`T-014` activity log, backup, export), PR #18 (`T-021` getting ready to go live), PR #19 (`T-019` sign-in follow-ups), PR #20 (`T-011` offline storage and sync) and PR #21 (`T-013` live updates, settings, health) are being reviewed.
**Broken:** nothing known. The databases are not tested on a Mac.

## What to do first

1. Review and merge what comes in from the tasks below.
2. T-030, T-032, T-036 and T-037 are being built. Next, as places free up: T-012 after T-011, T-015 after T-013 and T-014, T-022, T-031 after T-030.
3. The features have task files, T-030 to T-059 (D-009). The docks themselves wait for T-031, calls between docks.

The server needs the setting `FLICKER_JOBS_URL`, the control database as `flicker_jobs`.

## The address (O-3)

Done: the four Pages projects, `flicker-site`, `flicker-app`, `flicker-order` and `flicker-admin`, open over https at their own addresses with one blank page each. The sending domain in Brevo is authenticated.

Still to do: a sender and an API key in Brevo, and the Worker, private link and tunnel, which come with the server. T-021 holds the launch guide.

These projects were made by direct upload and cannot be switched to Git builds, so deploy with Wrangler. None of this blocks T-005 to T-015.

## Waiting for the owner

| No. | What | Needed before |
|---|---|---|
| O-1 | See whether Google Cloud billing accepts your payment method. Do not start the free trial yet | A test server |
| O-2 | Save the screens zip to `~/Flicker/start/design/` on the Mac | Screens in T-006 onwards |
| O-4 | Agree how the old acceptance tests carry over (D-006) | First dock |
| O-5 | Start Meta business and payment gateway verification | Follow-ups, online payment |
| O-6 | Ask a CA about bill number series per device and the service charge wording | Billing |
| O-7 | Pick a pilot cafe | First release |
| O-8 | Later: run screen prompts 10 to 13 (`design/missing-screen-prompts.md`) in Google Stitch. Prompts 1 to 9 are done | D10, D11 and parts of D14, D17, D19, D20 |
