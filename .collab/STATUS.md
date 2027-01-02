# Status

Updated 2 January 2027, 11:55 IST, by Claude (cloud lead). How to go on is in `HANDOVER.md`.

**Live:** `v1.7.1` (`1705eb15`), on the server and the four sites since 2 January, 11:26 IST. `main` is the same commit. The smoke test passed on its first run. Autopay is off for cards and UPI, paying by hand is on. The owner switched "Take real money" on at about 03:50 IST, before the real try. Real restaurants may be approved (D-049).
**`dev`, not live:** `v1.7.2` in the making: a till rings for a guest's order, call or UPI payment on every page (PR 209), and the log says in one word why a payment message was refused (PR 208).
**Open pull requests:** none.
**Being built:** nothing.
**Broken:** nothing that is known. The browser test `outlets.spec.ts:146` failed once, when the order screen did not open in time on a till, and passed 19 times since. Why is not known. Nothing was tried on a real phone, keyboard or printer.

## How far each part is

Counted from the "done when" lists, and rounded. 100 means built, reviewed and merged. It does not mean live, or tried on real phones. Work that waits on a branch counts in part.

| Part | Done | What is missing |
|---|---|---|
| Base, sign-up, admin (stage 0) | 97% | Not begun: closing an account (T-076), disk use (T-107) |
| Public site | 100% | |
| Restaurants paying us | 90% | Autopay: Razorpay refused the announcement of a monthly charge in test mode. So one real charge has to prove it (O-5). Paying by hand is proven on the live site: a real Rs 10 payment and its refund went through, with both emails |
| D01 Menu | 100% | |
| D02 Orders | 100% | |
| D05 Tables | 100% | |
| D06 Kitchen | 100% | |
| D08 QR ordering | 95% | Tries on real phones before it opens (O-10) |
| D03 Billing | 95% | The owner's CA on number gaps and credit notes |
| D07 Printing | 95% | A try on a real printer |
| D15 Punch card | 100% | |
| D16 Rewards | 95% | Prepaid credit is built, and only the test restaurant can sell it until a CA or lawyer has looked |
| D17 Follow-ups | 90% | How many gifts were used. Sending by itself is built and never tried with the real Meta. It needs the owner's account there (`docs/WHATSAPP.md`). Until then staff send by hand |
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

1. Prove autopay with one real charge (O-5). Tried on the live site with `v1.7.0` and working: stamps and a full punch card, a gift code that is used once, UPI from the table with a made-up UPI ID, the locked till's ring, closing the second outlet, and opening the page with the replies.
2. Check the look of Outlets.

The server needs the settings `FLICKER_JOBS_URL` and `FLICKER_JOBS_DATA_URL`, the control and the restaurant data database as `flicker_jobs`.

## Waiting for the owner

Resolved on 28 December 2026: **O-2** (screens zip saved on the Mac; stays out of this public repo per D-004) and **O-6** (as recorded by Antigravity, the CA approved bill number series per device and the service charge wording; Rule 4 still holds — service charge is never added by default).

| No. | What | Needed before |
|---|---|---|
| O-5 | Restaurants paying us: paying by hand works with real money. Left is the autopay trial, part C of `docs/REAL-PAYMENTS.md` | Online payment |
| O-8 | Choose what protects the daily requests at Cloudflare (`infra/edge/README.md`). The lead recommends a domain of our own | Printing QR codes |
| O-10 | Tries on real phones, each role on the live site | The first real restaurant |
| O-11 | A trial begins at the approval, not when the owner agrees, so an owner who agrees late loses days. Leave it, or begin it at the yes? | Nothing, a choice |
