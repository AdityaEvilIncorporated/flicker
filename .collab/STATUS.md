# Status

Updated 31 December 2026, 23:00 IST, by Claude (cloud lead), for the handover to a new Claude. Everything is saved and nobody is building. How to go on is in `HANDOVER.md`.

**Live:** `v1.1.0` (`c18c688`), on the server and all four sites since about 05:25 IST. `main` is the same commit. The pilot's owner has agreed to the newest terms and price. Ordering in the app is off for everyone (D-032).
**`dev`, not live:** practice orders, credit notes and bills for business guests, a waiter call for WhatsApp tables, loading and error pages, several phones in a row, the wrong "Served" taken back, printing screens, the public site's forms in the admin, and a deploy workflow that has never run.
**Open pull requests:** 139 punch card screens, 137 test restaurant. Neither is reviewed.
**Built, without a pull request:** T-103 calmer screens, T-105 busy server, T-120 ask first and the agreement form, T-124 payments by guests, and two small commits from the tries with Razorpay's test keys.
**Broken:** nothing known on `dev` or live, but the browser tests have not run on `dev` as a whole since today's merges. On branches: 3 sign-up browser tests on T-103, types and build on T-120, 2 test files on T-124. The databases are not tested on a Mac.

## How far each part is

Counted from the "done when" lists, and rounded. 100 means built, reviewed and merged. It does not mean live, or tried on real phones. Work that waits on a branch counts in part.

| Part | Done | What is missing |
|---|---|---|
| Base, sign-up, admin (stage 0) | 95% | On branches: busy server (T-105), asking only before approval (T-120), calmer screens (T-103). Not begun: closing an account (T-076), disk use (T-107) |
| Public site | 100% | |
| Restaurants paying us | 90% | Autopay: Razorpay refused the announcement of a monthly charge in test mode. Then live keys and a real try (O-5) |
| D01 Menu | 100% | |
| D02 Orders | 100% | |
| D05 Tables | 100% | |
| D06 Kitchen | 100% | |
| D08 QR ordering | 95% | Tries on real phones before it opens (O-10) |
| D03 Billing | 95% | The owner's CA on number gaps and credit notes |
| D07 Printing | 95% | A try on a real printer |
| D15 Punch card | 90% | The review of its screens (PR 139) |
| D16 Rewards, D17 Follow-ups, D18 Games | 0% | T-121 to T-123, no task files yet |
| D04 Payments by guests | 75% | Two tests, `dev`, a review (T-124). A gateway that confirms UPI by itself comes later |
| D09 Shifts, D12 Staff, D13 Reports | 0% | T-125 to T-127, no task files yet |
| D10 Stock, D11 Accounts, D14 Outlets, D19 Delivery, D20 Bar, D21 Meal plans, D22 Catering | 0% | Task files are written (T-128 to T-134) |

## What to do first

1. T-103: fix the three tests, run all browser tests, review, merge.
2. Review and merge PR 139 and PR 137.
3. T-105, T-120 and T-124, each with its pull request. Then every check on one commit, `v1.2.0`, live.

The whole order is in `HANDOVER.md`, part 4.

The server needs the settings `FLICKER_JOBS_URL` and `FLICKER_JOBS_DATA_URL`, the control and the restaurant data database as `flicker_jobs`.

## Waiting for the owner

Resolved on 28 December 2026: **O-2** (screens zip saved on the Mac; stays out of this public repo per D-004) and **O-6** (as recorded by Antigravity, the CA approved bill number series per device and the service charge wording; Rule 4 still holds — service charge is never added by default).

| No. | What | Needed before |
|---|---|---|
| O-5 | Restaurants paying us: the test keys work. Ask Razorpay whether recurring cards, UPI and UPI Autopay are on for the live account, and whether announcing a charge works for cards in test mode. Then live keys and "Take real money" | Online payment |
| O-8 | Choose what protects the daily requests at Cloudflare (`infra/edge/README.md`). The lead recommends a domain of our own | Printing QR codes |
| O-10 | Tries on real phones, each role on the live site, and a restore of a backup | Ordering in the app (D-032) |
| O-11 | A trial begins at the approval, not when the owner agrees, so an owner who agrees late loses days. Leave it, or begin it at the yes? | Nothing, a choice |
