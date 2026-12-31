# Status

Updated 31 December 2026, 14:00 IST, by Claude (cloud lead). The owner asked for the whole project to be finished, and for everything to go on to `main` and live.

**Live:** `v1.1.0` (`c18c688`), on the server and all four sites since about 05:25 IST. The smoke test passes. The pilot's owner has agreed to the newest terms and price. Ordering in the app is off for everyone (D-032).
**`dev`:** ahead of it by practice orders, credit notes with their screens, bills for business guests, a waiter call for WhatsApp tables, loading and error pages, adding phones by a code, and the wrong "Served" taken back.
**Being built:** T-103 calmer screens (lead), T-119 contact forms, T-094 punch card screens, T-095 printing screens. Next for each thread: T-120, then T-121 to T-123, then T-124 to T-127.
**Broken:** nothing known. The databases are not tested on a Mac.

## How far each part is

Counted from the "done when" lists, and rounded. 100 means built, reviewed and merged. It does not mean tried on real phones.

| Part | Done | What is missing |
|---|---|---|
| Base, sign-up, admin (stage 0) | 95% | Closing an account (T-076), disk use (T-107), busy server (T-105), asking only before approval (T-120) |
| Public site | 85% | Contact and other forms (T-119) |
| Restaurants paying us | 90% | Live keys and a real try, by the owner (O-5) |
| D01 Menu | 100% | |
| D02 Orders | 100% | |
| D05 Tables | 100% | |
| D06 Kitchen | 100% | |
| D08 QR ordering | 95% | Tries on real phones before it opens (O-10) |
| D03 Billing | 95% | The owner's CA on number gaps and credit notes |
| D07 Printing | 60% | Screens (T-095), a try on a real printer |
| D15 Punch card | 55% | Screens (T-094) |
| D16 Rewards, D17 Follow-ups, D18 Games | 0% | T-121 to T-123 |
| D04 Payments, D09 Shifts, D12 Staff, D13 Reports | 0% | T-124 to T-127 |
| D10 Stock, D11 Accounts, D14 Outlets, D19 Delivery, D20 Bar, D21 Meal plans, D22 Catering | 0% | Task files are written (T-128 to T-134) |

## What to do first

1. Review and merge what the threads deliver, then move `main` forward once every check passes on that commit.
2. T-103, T-105, T-107, T-076.
3. As soon as a build slot is free: T-128 to T-134, in the order on the board.

A stamp on the punch card is for one bill, not one order, as the plan says. The server needs the settings `FLICKER_JOBS_URL` and `FLICKER_JOBS_DATA_URL`, the control and the restaurant data database as `flicker_jobs`.

## The address (O-3)

Done: the four Pages projects, `flicker-site`, `flicker-app`, `flicker-order` and `flicker-admin`, open over https at their own addresses with one blank page each. The sending domain in Brevo is authenticated.

Still to do: a sender and an API key in Brevo, and the Worker, private link and tunnel, which come with the server. The launch guide is `docs/LAUNCH.md`.

These projects were made by direct upload and cannot be switched to Git builds, so deploy with Wrangler. None of this blocks T-005 to T-015.

## Waiting for the owner

Resolved on 28 December 2026: **O-2** (screens zip saved on the Mac; stays out of this public repo per D-004) and **O-6** (as recorded by Antigravity, the CA approved bill number series per device and the service charge wording; Rule 4 still holds — service charge is never added by default).

| No. | What | Needed before |
|---|---|---|
| O-5 | Restaurants paying us: the service's test keys in the vault, then a try, then live keys and "Take real money" | Online payment |
| O-8 | Choose what protects the daily requests at Cloudflare (`infra/edge/README.md`). The lead recommends a domain of our own | Printing QR codes |
| O-10 | Tries on real phones, each role on the live site, and a restore of a backup | Ordering in the app (D-032) |
| O-11 | A trial begins at the approval, not when the owner agrees, so an owner who agrees late loses days. Leave it, or begin it at the yes? | Nothing, a choice |
