# Status

Updated 28 December 2026 by the outgoing lead. New lead: read `HANDOVER.md` first.

**Now:** the project skeleton and its checks, the money, tax and receipt code, and the shared look are merged (T-001, T-002, T-003, T-008). `pnpm check` passes on `dev`. No features yet, and nothing is deployed.
**Open:** T-004 (databases) is in PR 5.
**Broken:** nothing known.

## What to do first

1. Finish PR 5. Its GitHub check is green, and a separate review found no leak between restaurants but 12 points to improve. Fixes are pushed (`d8578e6`). Check that a second reviewer has confirmed them, then bring the branch up to date with `dev` and merge.
2. Do T-005 (API base with safe errors).
3. Then T-006 and T-009, which can run side by side. The rest of the order is on the board.

## The address (O-3)

Four blank web projects exist in Flicker's Cloudflare. Attaching the four addresses, adding the email domain in Brevo and finishing the DNS prompt for the owner were still under way. Not proven yet: that pages in Flicker's account work on a domain held in Soma's account. This does not block T-005 to T-015.

## Waiting for the owner

| No. | What | Needed before |
|---|---|---|
| O-1 | See whether Google Cloud billing accepts your payment method. Do not start the free trial yet | A test server |
| O-2 | Save the screens zip to `~/Flicker/start/design/` on the Mac | Screens in T-006 onwards |
| O-3 | Add the DNS records in Soma's Cloudflare account with the prompt, to prove one blank page works | Printing any QR |
| O-4 | Agree how the old acceptance tests carry over (D-006) | First dock |
| O-5 | Start Meta business and payment gateway verification | Follow-ups, online payment |
| O-6 | Ask a CA about bill number series per device and the service charge wording | Billing |
| O-7 | Pick a pilot cafe | First release |
| O-8 | Run the missing screen prompts (`design/missing-screen-prompts.md`, 1 to 3 first) in Google Stitch | T-015 and the owner's home screens |
