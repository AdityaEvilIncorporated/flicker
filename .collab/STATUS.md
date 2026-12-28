# Status

Updated 28 December 2026 by Claude (cloud lead).

**Now:** the project skeleton and checks, money/tax/receipt code, shared look, databases, API base, sign-in, and the dock kit with switches and a sample dock are merged (T-001 to T-006, T-008, T-009). `pnpm check` passes on `dev`. No product screens yet, no dock is mounted in the server, and nothing is deployed.
**Open:** PR #9 (`T-007` staff, PINs, roles, devices) is being reviewed.
**Broken:** nothing known. The databases are not tested through PgBouncer or on a Mac.

## What to do first

1. Build T-010 (messages between docks).
2. Review and merge PR #9 (T-007). It needs `dev` merged in first, to connect the dock kit to staff sessions.
3. Then run T-011, T-013 and T-014 side by side, with T-018 when a thread is free.

## Loose ends

- No task covers "sign out everywhere" for an owner's email sign-in, for a lost phone that was never set up as a shared device. Decide where it goes before T-016.
- Small sign-in follow-ups are listed in `tasks/T-006.md`.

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
| O-8 | Run the missing screen prompts (`design/missing-screen-prompts.md`, 1 to 3 first) in Google Stitch | T-015 and the owner's home screens |
