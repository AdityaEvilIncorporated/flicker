# Status

Updated 28 December 2026 by Claude (cloud lead).

**Now:** the base up to staff is merged: skeleton and checks, money/tax/receipt code, shared look, databases, API base, sign-in, staff with PINs, roles and devices, the dock kit with switches, and messages between docks (T-001 to T-010). `pnpm check` passes on `dev`. The public site pages are built, with the legal pages marked draft (T-020). No app screens yet, no dock is mounted in the server, and nothing is deployed.
**Open:** PR #14 (`T-018` dock kit follow-ups) and PR #16 (`T-014` activity log, backup, export) are being reviewed.
**Broken:** nothing known. The databases are not tested through PgBouncer or on a Mac.

## What to do first

1. Review and merge what comes in from the tasks below.
2. T-011, T-013, T-019 and T-021 are being built. Next, as places free up: T-032 after T-018, T-030, T-037, and T-012 after T-011.
3. The features have task files, T-030 to T-059 (D-009). None starts before T-010 and T-018, except T-030 and T-037.

The server needs the setting `FLICKER_JOBS_URL`, the control database as `flicker_jobs`.

## The address (O-3)

**Exists in Flicker's Cloudflare:** four Pages projects, `flicker-site`, `flicker-app`, `flicker-order` and `flicker-admin`, each serving one blank page. Each has its own address attached, waiting for DNS. There is no Worker, private network link, tunnel or API token yet.
**Exists in Flicker's Brevo:** the sending domain, not verified yet. No sender or API key.

After the owner has run the DNS prompt in Soma:

1. In each Pages project, open Custom domains and use "Check DNS records" if it is not Active. Open all four addresses over https. Error 1014 means Cloudflare refuses the link between the two accounts, and then D-005 must be looked at again.
2. In Brevo, open the domain settings, verify the records and authenticate the domain. Then add a sender address on it.
3. Read Soma's report on shared cookies and allowed origins, and act on what concerns Flicker.
4. The Worker, private link and tunnel come later, with the server.

These projects were made by direct upload and cannot be switched to Git builds, so deploy with Wrangler. None of this blocks T-005 to T-015.

## Waiting for the owner

| No. | What | Needed before |
|---|---|---|
| O-1 | See whether Google Cloud billing accepts your payment method. Do not start the free trial yet | A test server |
| O-2 | Save the screens zip to `~/Flicker/start/design/` on the Mac | Screens in T-006 onwards |
| O-3 | Paste the finished DNS prompt into Soma's agent (7 records), to prove one blank page works | Printing any QR |
| O-4 | Agree how the old acceptance tests carry over (D-006) | First dock |
| O-5 | Start Meta business and payment gateway verification | Follow-ups, online payment |
| O-6 | Ask a CA about bill number series per device and the service charge wording | Billing |
| O-7 | Pick a pilot cafe | First release |
| O-8 | Later: run screen prompts 10 to 13 (`design/missing-screen-prompts.md`) in Google Stitch. Prompts 1 to 9 are done | D10, D11 and parts of D14, D17, D19, D20 |
