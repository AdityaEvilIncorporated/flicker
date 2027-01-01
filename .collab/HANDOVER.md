# Handover

Written 31 December 2026 by the lead that left, and brought up to date on 1 January 2027 by the cloud lead. This repository has the code and its state. What it cannot hold is under "Not in the repo".

## 1. Take the lead

1. Read `AGENTS.md`, this file, `STATUS.md`, `BOARD.md` and the last ten lines of `DECISIONS.md`. Search `LESSONS.md` when something breaks. Where a file says that only the owner deploys, D-037 is newer.
2. On the `coord` branch, put your name and a time about 3 hours away in `.collab/LEASE.md`, commit and push. If the push is rejected, somebody else has it: stop. Renew it while you work.
3. Go on with part 4, in that order.

If the lease is held by somebody else and its time has not passed, you help: take the task the lead gives you, do not merge, and edit nothing in `.collab/` but your task file.

## 2. What is live

- `v1.1.0` (`c18c688`) on the server and all four sites, since 31 December, 05:25 IST. `main` is at the same commit. The smoke test passed.
- Ordering in the app is off for everyone and stays off until D-032 is met.
- The pilot's owner agreed to the newest terms and price.
- A made-up test restaurant is on the real server too, made by the script of PR 137. Its first orders have no kitchen tickets; the cause is repaired on `dev`, and the script runs again after the release.

## 3. Merged into `dev`, not live

Pull requests 120, 124, 126 to 167 and 169. Up to 138: payment values reach the server safely, practice orders, a waiter call for WhatsApp tables, credit notes and bills for business guests, loading and error pages, several phones in a row, "Served" taken back, printing screens, the forms of the public site, and the deploy workflow. After that: the test restaurant, a busy server, asking only before approval, the agreement form, the new look, and the docks Payments, Shifts, Stock, Staff, Reports, Punch card, Rewards, Follow-ups, Games, Delivery, Accounts, Meal plans, Bar and Catering. Prepaid credit in Rewards can only be sold by the test restaurant.

For the release that brings them (`v1.2.0`):

- It needs no `server.sh setup`. In `infra/server` only the names of the live payment keys are new. So the owner runs `server.sh setup` once before those keys are sent to the server.
- The server goes first, the four sites straight after. The edge Worker goes out together with the public site, otherwise the new forms do not arrive.
- The features page says that Billing is ready (PR 155), but sign-up offers only what is "Live" in the real admin's price list. The sites go out even if Billing is not "Live" there (D-046). Games, Bar, Meal plans and Catering stay "Coming soon" there (D-040, D-044).
- There are new database steps: control 0100 and 0101, data 0021, and in the docks billing 0330 to 0332 and 0340, orders 0242, 0244 and 0260, tables 0521, kitchen 0604, QR 0855, payments 0400, 0401 and 0410 to 0413, punch card 1520, and the first ones of shifts 0900 and 0901, stock 1000, accounts 1100, staff 1200, rewards 1600 and 1601, follow-ups 1700, games 1800, delivery 1900, bar 2000, meal plans 2100 and catering 2200. Try them on a restored backup first.
- The deploy workflow (PR 136) has never run, and the GitHub secrets it needs were not made yet. Without it: `edge.mjs production <tag>` from the Mac, see `docs/LAUNCH.md`, "Later releases".

For the release after it (`v1.3.0`): pull requests 168 and 170 to 176. What is new for a restaurant:

- **Several outlets** with one menu, each with its own tables, bills, drawer and staff. With one outlet nothing looks different. Keep "Outlets" on "Coming soon" in the admin's price list at first (see below).
- **Simpler screens.** Guests add a dish with one tap and can search a long menu. Home shows the day's work only, and what is set once is in Settings. "Floor" is called Tables, "Order places" QR codes, and "Bookings" Reservations. Tell the pilot before their staff look for the old names.
- **Keyboard shortcuts** at a computer, from a table to a paid bill. `?` lists them.
- Cash of Meal plans and Catering counts in the drawer, and a restaurant under the composition scheme gets Catering quotes without GST.

For the release itself:

- `infra/` is unchanged, so no `server.sh setup`.
- There are 18 new database steps, all for restaurant data: 1400 to 1412, 1901, 1902, 2001, 2002 and 2201. Some have lower numbers than steps of `v1.2.0`. That is fine: the runner applies what is missing. They were tried on a database that `v1.2.0` had filled with its test restaurant: every row stayed the same, the result equals a new database, and both `v1.2.0` and the new version work on it. The Mac tried them on a real backup too, after the steps of `v1.2.0`, and the row counts stayed the same.
- **Going back to `v1.2.0` is safe only while no restaurant has records at a second outlet.** With one, `v1.2.0` loses nothing, but it saves the second outlet's new records as the first one's, for good, shows both together, charges the shared prices, and gives a manager of one outlet the rights of a full manager. So leave "Outlets" on "Coming soon" until `v1.3.0` has run well for some days. Once a real restaurant has a second outlet, mend forward and do not go back. After any way back, the next release must contain these 18 steps, or the runner refuses it.
- The server goes first, the four sites straight after.

## 4. Open work, in this order

1. `v1.2.0` is commit `5a15cb6248ab9520c07ec85e9be35c3748ce1a36`. Every browser test passed on it. `pnpm pages` passes on it. On the Mac, move `main` forward to it without force, tag it, and put it live. Later commits of `dev` are for `v1.3.0`.
2. `v1.3.0`, once `v1.2.0` is live and its smoke test passed. Its commit is the merge of the pull request "Ready for v1.3.0" into `dev`. That is `6806fdb63a9757115462a313a09490b556604b13`, and `pnpm pages` passes on it. On the Mac: move `main` forward to it without force, tag it `v1.3.0`, then the steps of `docs/LAUNCH.md`, "Later releases", with `v1.3.0` in place of `v1.2.0`.
3. Every new dock table needs `app.keep_to_outlet`, or a reason why it is shared (`docks/outlets/README.md`).
4. Smaller things left from reviews: two rare cases in Stock are mended (PR 163), and nothing else is open.
5. T-107 and T-076. Nothing is built for either.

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
