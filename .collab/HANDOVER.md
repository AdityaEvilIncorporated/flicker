# Handover

Written 31 December 2026 by the lead that left, and brought up to date on 1 January 2027 by the cloud lead. This repository has the code and its state. What it cannot hold is under "Not in the repo".

## 1. Take the lead

1. Read `AGENTS.md`, this file, `STATUS.md`, `BOARD.md` and the last ten lines of `DECISIONS.md`. Search `LESSONS.md` when something breaks. Where a file says that only the owner deploys, D-037 is newer.
2. On the `coord` branch, put your name and a time about 3 hours away in `.collab/LEASE.md`, commit and push. If the push is rejected, somebody else has it: stop. Renew it while you work.
3. Go on with part 4, in that order.

If the lease is held by somebody else and its time has not passed, you help: take the task the lead gives you, do not merge, and edit nothing in `.collab/` but your task file.

## 2. What is live

- `v1.7.3` (`6c8fd676`), on the server and the four sites since 2 January, 13:36 IST. `main` is at the same commit. It replaced `v1.7.2` (`9fd91bac`). With `v1.3.2` (`2b1fcae6`) a full restore of a real backup said "The copy is good" (T-139), so real restaurants may be approved.
- Ordering in the app may be on for everyone (D-048). Every restaurant on the server is a test one. The switch is in the admin, for everyone and for each restaurant.
- The pilot's owner agreed to the newest terms and price.
- A made-up test restaurant is on the real server too, made by the script of PR 137. The script ended well on `v1.4.0` to `v1.7.0` too, and was not run on `v1.3.2`. It only fills in data and leaves out what is there already, without a word: the guest who looked at their bill, new in `v1.4.0`, is still missing on the live site.

## 3. The releases

`v1.2.0`: pull requests 120, 124, 126 to 167 and 169. What still counts from it:

- In `infra/server` the names of the live payment keys are new. The owner runs `server.sh setup` once before those keys are sent to the server.
- The features page says that Billing is ready (PR 155), but sign-up offers only what is "Live" in the real admin's price list. The sites go out even if Billing is not "Live" there (D-046). Games, Bar, Meal plans and Catering stay "Coming soon" there (D-040, D-044).
- The deploy workflow (PR 136) has never run, and the GitHub secrets it needs were not made yet. Without it: `edge.mjs production <tag>` from the Mac, see `docs/LAUNCH.md`, "Later releases".

`v1.3.0`, live: pull requests 168 and 170 to 177. What is new for a restaurant:

- **Several outlets** with one menu, each with its own tables, bills, drawer and staff. With one outlet nothing looks different. Keep "Outlets" on "Coming soon" in the admin's price list at first (see below).
- **Simpler screens.** Guests add a dish with one tap and can search a long menu. Home shows the day's work only, and what is set once is in Settings. "Floor" is called Tables, "Order places" QR codes, and "Bookings" Reservations. Tell the pilot before their staff look for the old names.
- **Keyboard shortcuts** at a computer, from a table to a paid bill. `?` lists them.
- Cash of Meal plans and Catering counts in the drawer, and a restaurant under the composition scheme gets Catering quotes without GST.

For the release itself:

- `infra/` is unchanged, so no `server.sh setup`.
- There are 18 new database steps, all for restaurant data: 1400 to 1412, 1901, 1902, 2001, 2002 and 2201. Some have lower numbers than steps of `v1.2.0`. That is fine: the runner applies what is missing. They were tried on a database that `v1.2.0` had filled with its test restaurant: every row stayed the same, the result equals a new database, and both `v1.2.0` and the new version work on it. The Mac tried them on a real backup too, after the steps of `v1.2.0`, and the row counts stayed the same.
- **Going back to `v1.2.0` is safe only while no restaurant has records at a second outlet.** With one, `v1.2.0` loses nothing, but it saves the second outlet's new records as the first one's, for good, shows both together, charges the shared prices, and gives a manager of one outlet the rights of a full manager. So leave "Outlets" on "Coming soon" until `v1.3.0` has run well for some days. Once a real restaurant has a second outlet, mend forward and do not go back. After any way back, the next release must contain these 18 steps, or the runner refuses it.
- The server goes first, the four sites straight after.

`v1.3.1`, live: pull requests 178 to 183.

- **Busy screens.** While changes keep coming, a staff screen loads at most every 2 seconds and the kitchen's board every second, so that a busy till stays below its 300 requests a minute.
- **Delivery tells the rider what the bill comes to**, with tax and discount. Until then it told the order's sum before tax. A delivery that was billed before the release keeps the old sum until its order or bill changes.
- **Each restaurant has its own prices**, typed in while its request is approved (D-047). A price under Prices in the admin is optional and only fills in that form. Sign-up names no price.
- **A reload brings the new version** of the staff app, if no other tab is open. A browser that runs an older version needs "Update now" or all its tabs closed once more.
- The setup list asks for the tax, and the first person who adds themselves is the owner.

For the release itself:

- Two new database steps: 0102 in the control database, 1903 for restaurant data. Both are safe while `v1.3.0` runs. `infra/` is unchanged, so no `server.sh setup`.
- Step 0102 changes the price list: a price of 0 becomes none, and "Beta" becomes "Live" for the 17 finished features. What somebody had set to "Coming soon" stays. Look at Prices in the real admin after the release.
- The server goes first, the four sites straight after. Going back to `v1.3.0` is safe: it takes a missing price for "not on sale". The release after that must contain both steps.

`v1.3.2`, live: pull requests 184 to 188.

- **The last check of a restore** takes good copies and still finds damaged ones (T-139). `server.sh restore` sends the program of the commit that is checked out on the Mac.
- **Pages no longer stay blank after a release.** A file that is missing for a moment is a 404 that no browser keeps, and a page whose files did not load opens itself again, or says so with a button. A page opened while the sites of this release go out can still stay blank once, because the old version is the one that is open.
- **A locked till** shows and rings for waiting QR orders and calls.
- **An outlet can close** while guests have prepaid meals, credit or points, because all outlets share those.

For the release itself: no database step, `infra/server` is unchanged, so no `server.sh setup`. The server goes first, the four sites straight after. The smoke test now also asks each site for a file that is not there. Going back to `v1.3.1` is safe.

`v1.4.0`, live: pull requests 189, 190 and 192.

- **Guests pay by UPI from the table** (T-140). They see their own party's bill on their phone and pay straight to the restaurant. Nothing here can see that money, so a bill is paid only once staff tap that it came. It needs the restaurant's UPI ID under Payments.
- **Restaurants pay their plan by hand.** "Your plan" shows what is due and a "Pay" button. Autopay is a choice of its own and off for everybody until one real monthly charge has worked. A real Rs 10 payment by hand and its refund went through on the live site, for a made-up restaurant. Three days before a trial ends the owner gets an email.
- `docs/REAL-PAYMENTS.md` has the steps for real payments. Each of them is the owner's. The owner has done parts A and B, and "Take real money" is on since 2 January. Part C, the autopay trial, is open.
- The smoke test asks for up to a minute before it says that a missing file is answered wrongly.

Its two database steps, 0103 in the control database and 1413 for restaurant data, were tried on a restored backup first. By its author going back to `v1.3.2` is safe; nobody has tried it. `infra/` is unchanged, so there was no `server.sh setup`; part A of `docs/REAL-PAYMENTS.md` has one of its own.

`v1.5.0`, live: pull requests 191 and 194 to 199.

- **A punch card that is a pleasure** (PR 191). Stamps land one after the other, and a filled card turns over to its reward. A tap ends it, and nothing moves for who asks their phone for less motion.
- **Guests start and find their card at the table.** The menu, QR ordering and the page of an order show the guest's own card, or a way to start one with a first name only. A phone number is refused there on purpose: anyone can type somebody else's. Two cards of one guest can't be joined yet.
- **Follow-ups go out by themselves on WhatsApp** (PR 196), from one number of ours for all restaurants. A guest starts the chat from the menu, an order or their punch card, and that is their yes. Any stop, or another phone number, ends it until the guest starts again. It does nothing until the server has the six values of `docs/WHATSAPP.md` and a superadmin gives the restaurant a monthly limit, which is 0 for all. It was never tried with the real Meta.
- `server.sh settings` says at the end whether the payment keys and the WhatsApp values went along.

Its two database steps, 0104 in the control database and 1701 for restaurant data, were tried on a restored backup first. Both only add or allow more, so going back to `v1.4.0` should be safe; nobody has tried it. `infra/server/flicker.sh` knows the new settings. `server.sh setup` was not run for the release, and has to run once before the WhatsApp values are sent.

`v1.6.0`, live: pull requests 201 and 202.

- **A message can bring a gift** (PR 202): percent off, rupees off or a free dish, with a code that works once and only for its guest. A manager can also send an offer to everybody who agreed, to regulars, or to guests who stayed away. The screen shows the number of messages and the cost first. It works by hand too, without the shared WhatsApp number.
- It needs Rewards. While Rewards is off, a message goes without its gift, and offers wait.
- **A guest's own punch card** takes no phone number as a name (PR 201).

Its two database steps, 1602 and 1702, are both for restaurant data and only add or allow more. They were tried on a restored backup first. Nobody has tried going back to `v1.5.0`: it should be safe for the records, but the codes that guests have would not work there. `infra/` is unchanged.

`v1.7.0`, live: pull request 204.

- **Staff read and answer what guests write on WhatsApp**, under "Replies on WhatsApp". An answer goes only within 24 hours after the guest wrote, and never after a stop.
- **Automatic answers**, off until a manager switches them on. No AI model: the link to the menu, the guest's own page, up to seven questions that the restaurant typed, and always "Ask a person".
- Both need the shared number at Meta, so until that is set up nothing changes for anybody.
- Left for later: a question that a guest tapped is marked as read before the answer has left, and an answer that was on its way when the server stopped says so for good.

Its two database steps, 1703 and 1704, are both for restaurant data and only add. They were tried on a restored backup first. Nobody has tried going back to `v1.6.0`. `infra/` is unchanged. Cloudflare refused one upload of this release, and the same one went through a moment later. Since `v1.7.1` a release tries again by itself.

`v1.7.1`, live: pull requests 205 and 206.

- **A bank can take the payment that confirms a card and still refuse the card for autopay.** The owner's page now says so, and the restaurant's Billing in the admin shows the bank's reason. Before, the page said that autopay was approved. What is charged, and when, did not change.
- No database step, and `infra/` is unchanged. Nobody has tried going back to `v1.7.0`.

`v1.7.2`, live: pull requests 208 and 209.

- **A till rings on every page** for a guest's order, call or UPI payment (T-143). Before, it rang only on Home, on the pages for these, and when it was locked.
- When a message of the payment service is refused, the log has `pay.message_refused` with `missing`, `malformed` or `wrong`. `wrong` most likely means that the saved secret is not the one the service uses.
- No database step, and `infra/` is unchanged. Nobody has tried going back to `v1.7.1`, or the new ring on the live site.

`v1.7.3`, live: pull request 212.

- **A guest cannot say that they paid** (T-144, decided by the owner). The till rings as soon as they go to pay by UPI, and staff are asked until they answer or the guest says that they did not pay. Only staff record the payment.
- Once less is due than what the guest went to pay, their phone offers no way to pay it. Staff can clear the question on a bill that is paid already with "It did not come".
- No database step, and `infra/` is unchanged. Nobody has tried going back to `v1.7.2`, or the new steps on the live site.

## 4. Open work, in this order

1. The next release, when there is something for it. On the Mac, as for every release: `pnpm pages`, try new database steps on a restored backup, move `main` forward without force, tag, then `docs/LAUNCH.md`, "Later releases".
2. Every new dock table needs `app.keep_to_outlet`, or a reason why it is shared (`docks/outlets/README.md`).
3. Smaller things left from reviews: two rare cases in Stock are mended (PR 163), and nothing else is open.
4. T-107 and T-076. Nothing is built for either.

Bar, prize games and prepaid meals stay "coming soon" for real restaurants until a CA or lawyer has looked at them (D-040).

## 5. How the lead works

- One task, one branch, one pull request into `dev`. At most 4 are built at once, everybody together (D-020).
- Before a merge: the branch has the newest `dev`, `pnpm check` and GitHub's `check` pass, and somebody who did not write it has reviewed that commit. A fresh session counts. Write the approved commit in a comment on the pull request. If only `dev` was merged in afterwards, with conflicts in lists or imports, the approval still counts; say so there.
- GitHub checks pull requests only, not `dev`, and runs no browser tests.
- After a merge, update the task file, `BOARD.md` and `STATUS.md`.
- Every browser test means: in `apps/web` the configs `playwright.config.ts`, `.docks`, `.signup`, `.live` and `.stage0` (after building the site and order apps), and in `apps/admin` its own. One after the other, because they use the same ports (F-019).
- Tags can only be pushed from the Mac, and the server is reached from the Mac only.
- An urgent fix for what is live goes on a branch from the commit that is live.

Who decides what:

- **Agents, without asking:** building, testing, reviews by another agent, merging, moving `main` forward, and putting a version live once every check passes (D-037). Screens need no approval first (D-035).
- **Only the owner:** paying, terms with outside companies, permission prompts, the vault's master password and recovery codes.

## 6. What must never happen

- **`FLICKER_PAY_TEST_KEYS` on the real server.** The server refuses to start with test keys there, on purpose.
- **A new key for the payment account.** Another product uses the same account (D-033).
- Any change to that other product: its code, accounts or billing. Its code may be read to learn from.
- A changed golden bill or locked test, a deleted bill, a force-push, a secret in git or chat.
- Saying that something was reviewed or tested when it was not.
- Taking the terms and privacy pages off the live site: without them nobody can agree, and nobody can start.

## 7. Easy to miss

- Node 24: `export PATH=/opt/node24/bin:$PATH` on Claude's cloud machines only. After merging `dev`, run `pnpm install --frozen-lockfile`.
- Migrations are numbered plain SQL with our own runner, not Drizzle Kit. Use only the numbers on the board. `packages/db/README.md` explains it.
- Large objects in Postgres are banned by a rule in that README only; no check catches them.
- The bill code and its tests are locked by checksums in `packages/money/locked-tests.json`.
- A restaurant whose owner never agreed to its newest price stops until they do, on the first page after signing in by email.
- Run the dock browser tests with 1 worker, as the config says.
- `docks/tables/tests/guests.test.ts` can fail with `CONFLICT` once in a while. It is known and noted in T-051.
- `CLAUDE.md` only points to `AGENTS.md`.

## Not in the repo

| What | Where | Why |
|---|---|---|
| Screens zip, original design system | `~/Flicker/start/design/` on the owner's Mac, and the old Claude project's Library | Real restaurant names and phone numbers (D-004) |
| Product address (`$BASE`) | Vault item `flicker/public` | D-005 |
| Passwords and keys, and the test restaurant's sign-ins | Bitwarden, through `scripts/secret.sh`. The owner unlocks it with `flicker-unlock.command` on the Mac's Desktop | Never in git |
| Settings for a deploy | `~/Flicker/launch-env.sh` on the Mac | Server details |
| The other product's lessons | With the owner | Only entries that apply here were copied to `LESSONS.md` |

The prompts for missing screens are in `design/missing-screen-prompts.md`; agreed screens are described in `design/AGREED-SCREENS.md`.
