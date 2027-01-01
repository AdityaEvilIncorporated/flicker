# Status

Updated 1 January 2027, 22:15 IST, by Claude (cloud lead). How to go on is in `HANDOVER.md`.

**Live:** `v1.2.0` (`5a15cb62`) since 1 January, 22:07 IST: the new look and thirteen more docks. The smoke test and the script of the test restaurant passed. `v1.3.0` (`6806fdb6`) is tagged, `main` is at it, and the Mac is putting it live. Ordering in the app is off for everyone (D-032).
**`dev`, not live:** busy staff screens stay below their request limit (PR 179). It goes out as `v1.3.1`, with what the tests on the live site find.
**Open pull requests:** none.
**Being built:** nothing new. The live site is being tested with real accounts, and its faults come first.
**Broken:** nothing known on `dev` or live. All browser tests passed on `v1.3.0` (base 43, docks 171, platform 3, sign-up 4, live 1, stage 0 2, admin 8). None of it was tried on a real phone, keyboard or printer.

## How far each part is

Counted from the "done when" lists, and rounded. 100 means built, reviewed and merged. It does not mean live, or tried on real phones. Work that waits on a branch counts in part.

| Part | Done | What is missing |
|---|---|---|
| Base, sign-up, admin (stage 0) | 97% | Not begun: closing an account (T-076), disk use (T-107) |
| Public site | 100% | |
| Restaurants paying us | 90% | Autopay: Razorpay refused the announcement of a monthly charge in test mode. Then live keys and a real try (O-5) |
| D01 Menu | 100% | |
| D02 Orders | 100% | |
| D05 Tables | 100% | |
| D06 Kitchen | 100% | |
| D08 QR ordering | 95% | Tries on real phones before it opens (O-10) |
| D03 Billing | 95% | The owner's CA on number gaps and credit notes |
| D07 Printing | 95% | A try on a real printer |
| D15 Punch card | 100% | |
| D16 Rewards | 95% | Prepaid credit is built, and only the test restaurant can sell it until a CA or lawyer has looked |
| D17 Follow-ups | 80% | Sending by itself needs the owner's WhatsApp business account and a price per message. Until then staff send by hand |
| D18 Games | 95% | A CA or lawyer, before it opens to real restaurants (D-040) |
| D04 Payments by guests | 90% | A gateway that confirms UPI by itself |
| D09 Shifts and cash | 100% | |
| D12 Staff | 95% | A try of the check-in code with a real phone |
| D13 Reports | 100% | |
| D10 Stock | 95% | Use by add-ons, photos of purchase bills |
| D19 Delivery | 95% | A real app's payout file, a real phone |
| D11 Accounts | 95% | The owner's CA tries the GSTR-1 and Tally files |
| D14 Outlets | 95% | Its look checked against the new design |
| D20 Bar | 90% | A CA and a lawyer, before it opens to real restaurants (D-040) |
| D21 Meal plans | 95% | A CA, before it opens to real restaurants (D-040) |
| D22 Catering | 95% | The accountant, before it opens to real restaurants (D-044) |

## What to do first

1. Put `v1.3.0` live from the Mac, as in `HANDOVER.md`, parts 3 and 4.
2. Mend what the tests on the live site find, and release it as `v1.3.1`. Ordering in the app waits for that release.
3. Check the look of Outlets.

The server needs the settings `FLICKER_JOBS_URL` and `FLICKER_JOBS_DATA_URL`, the control and the restaurant data database as `flicker_jobs`.

## Waiting for the owner

Resolved on 28 December 2026: **O-2** (screens zip saved on the Mac; stays out of this public repo per D-004) and **O-6** (as recorded by Antigravity, the CA approved bill number series per device and the service charge wording; Rule 4 still holds — service charge is never added by default).

| No. | What | Needed before |
|---|---|---|
| O-5 | Restaurants paying us: the test keys work. Ask Razorpay whether recurring cards, UPI and UPI Autopay are on for the live account, and whether announcing a charge works for cards in test mode. Then live keys and "Take real money" | Online payment |
| O-8 | Choose what protects the daily requests at Cloudflare (`infra/edge/README.md`). The lead recommends a domain of our own | Printing QR codes |
| O-10 | Tries on real phones, each role on the live site, and a restore of a backup | Ordering in the app (D-032) |
| O-11 | A trial begins at the approval, not when the owner agrees, so an owner who agrees late loses days. Leave it, or begin it at the yes? | Nothing, a choice |
