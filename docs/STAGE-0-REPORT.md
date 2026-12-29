# Stage 0 check

29 December 2026, for the owner. An earlier agent, which may also have built parts of the base, wrote the attack, slow phone and offline tests and the load test plan. Another agent, which wrote none of the base, then checked them, broke things on purpose to test them, and wrote this report.

**Result: the base is ready for a test server and for building features on.** Do not let a real restaurant in before every row under "Not done yet" marked "Before the first restaurant" or "While launching" is finished. No fault was found that loses data or shows one restaurant's data to another. One small fault is open, below.

## What was tried

| What | Result |
|---|---|
| All automated checks (`pnpm check`, `pnpm pages`) | Pass |
| Every role in a browser: superadmin, admin, owner, manager, cashier, waiter, kitchen, and a diner without a code | Pass. The main screens also at computer width and in dark mode |
| Signup from first page to a working restaurant, with an owner and an admin | Pass |
| Accessibility rules (WCAG 2.2 AA, by a program), keyboard, size of buttons | Pass |
| Public pages on a slow phone line (400 kbit/s, slowed processor) | Each opens within 3 seconds, under 75 KB, no script |
| One restaurant attacking another: pages, photos, data download, live updates, offline records | Nothing got through |
| The computer's disk really full while offline | Nothing lost, nothing sent twice |
| Launch guide on an empty Ubuntu 24.04 machine | Works, see below |

**The attack tests were tested too.** Six protections were switched off on purpose, one at a time: the database's own rule, the restaurant taken from the sign-in, the live update channels, the offline key, the offline pass and the restaurant on a sync. The tests failed each time, as they should.

**One unsteady test was repaired.** The idle lock test failed about 1 run in 3 because it stopped its clock in the past, and because the screen could lock before the test's tap. It then passed 30 times out of 30.

## The launch guide on an empty machine

`docs/LAUNCH.md` C1 to C3 and C7, `status`, and "Going back" were run as written, against a practice machine that stood in for Google's. They worked, also after a restart and when updating a running release to a newer one. The backup made there was restored on another database with the command in `infra/backup/README.md`, and ended with "The copy is good".

Three things had a stand-in or could not be tried:

- **Google Cloud and the vault program** were small stand-ins, with made-up values.
- **The tunnel.** With a made-up token the install says plainly that the tunnel is not connected. After that a stand-in answered for it.
- **The bucket.** The backup is made, but copying it needs the real bucket. Until copying works, `server.sh install` refuses to update a running server, on purpose. `install without-backup` was used here.

## Open fault, small

When the disk is really full, the app refuses the record, as it should, but with the wrong reason. The offline client gives `AbortError` for the first record and a bare `QuotaExceededError` after that, never the `STORAGE_FULL` it promises. A screen would show a general error instead of "This device is full". No screen uses it yet, so fix it before the first screen that saves offline (T-069). The cause is in `packages/station/offline/client`: only a failed write is translated, not a failed opening of the storage or an ended transaction. The automated test only pretends the disk is full, which is why it did not notice.

## Not done yet

These need a real device, the real accounts or the owner. None of them has been tried.

| What | When |
|---|---|
| The staff app and the public site on a real Android phone and a real iPhone | Before the first restaurant |
| Safari on iPhone and Mac: installing the app, opening it offline, the camera, keeping offline records | Before the first restaurant |
| Passing records between two Android phones by QR code | Before the first restaurant |
| A person using a screen reader: VoiceOver and TalkBack | Before the first restaurant |
| A full disk on a real phone (tried only on a computer, in Chromium) | Before the first restaurant |
| The Google Cloud commands, the real tunnel to the server, and copying a backup to the real bucket | While launching |
| Putting the four sites on their real addresses, and the check on them (`LAUNCH.md` C4 and C5) | While launching |
| The sites' own addresses when the domain is in another Cloudflare account (B10). Do it a day early | While launching |
| The alarm for when the daily requests run out (B11) | While launching |
| The owner's choice of what protects the daily requests (B12) | Before a restaurant shows a QR code |
| Real emails with sign-in codes | While launching |
| Restoring a backup of the real server on the Mac, and the backup key on paper | Before the first restaurant |
| Publishing the privacy, terms and refund pages. Signup refuses every request until then | Before signup opens |
| The load test: the plan is `docs/LOAD-TEST-PLAN.md`, nothing has been run | During the Google trial, before day 80 |

A diner's own pages are not part of the base. They come with QR ordering.

## To run it again

`pnpm check`, `pnpm pages`, `pnpm --filter @flicker/web a11y` and `pnpm --filter @flicker/admin a11y`. The attack tests are `apps/api/src/stage0-isolation.test.ts`.
