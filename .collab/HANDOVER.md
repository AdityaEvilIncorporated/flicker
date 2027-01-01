# Handover

Written 31 December 2026, 23:00 IST, by the lead that is leaving (Claude), for the new Claude that takes over. This repository has the code and its state. What it cannot hold is under "Not in the repo". Nobody is building anything now.

## 1. Take the lead

1. Read `AGENTS.md`, this file, `STATUS.md`, `BOARD.md` and the last ten lines of `DECISIONS.md`. Search `LESSONS.md` when something breaks. Where a file says that only the owner deploys, D-037 is newer.
2. On the `coord` branch, put your name and a time about 3 hours away in `.collab/LEASE.md`, commit and push. If the push is rejected, somebody else has it: stop. Renew it while you work.
3. Go on with part 4, in that order.

If the lease is held by somebody else and its time has not passed, you help: take the task the lead gives you, do not merge, and edit nothing in `.collab/` but your task file.

## 2. What is live

- `v1.1.0` (`c18c688`) on the server and all four sites, since 31 December, 05:25 IST. `main` is at the same commit. The smoke test passed.
- Ordering in the app is off for everyone and stays off until D-032 is met.
- The pilot's owner agreed to the newest terms and price.
- A made-up test restaurant is on the real server too, made by the script of PR 137. Its first orders have no kitchen tickets; the newer commit of that pull request repairs the cause and was tried on a local copy only.

## 3. Merged into `dev`, not live

Pull requests 120, 124 and 126 to 138, except 137: payment values reach the server safely, practice orders, a waiter call for WhatsApp tables, credit notes and bills for business guests with their screens, loading and error pages, several phones in a row, "Served" taken back, printing screens, the forms of the public site that land in the admin, and the deploy workflow.

For the release that brings them (`v1.2.0`):

- `infra/server/flicker.sh` changed, so `server.sh setup` must run once before `server.sh install`.
- The server goes first, the four sites straight after. The edge Worker goes out together with the public site, otherwise the new forms do not arrive.
- There are new database steps: control 0100, data 0021, orders 0242, billing 0330 and 0331, tables 0521, kitchen 0604, QR 0855. Try them on a restored backup first.
- The deploy workflow (PR 136) has never run, and the GitHub secrets it needs were not made yet. Without it: `edge.mjs production <tag>` from the Mac, see `docs/LAUNCH.md`, "Later releases".
- `dev` as it is now had a full `pnpm check` only up to PR 132 and 133. The later ones passed GitHub's check one by one. The browser tests have not run on `dev` as a whole.

## 4. Open work, in this order

"Next" and "Broken" are in full in each task file, on its own branch. All branches are pushed.

| Order | Branch | State | Next step |
|---|---|---|---|
| 1 | `task/T-103` calmer screens | Built, no pull request, not reviewed. 3 sign-up browser tests fail, probably on old words | Fix the three, run all browser tests, review, merge. It goes first because it changes `ui/dock.ts` of every dock |
| 2 | `task/T-094` punch card screens, PR 139 | Built and tested by its author, not reviewed | Merge `dev`, adapt to T-103, run `punch-card.spec.ts` again, review `docks/punch-card/api/stamps.ts` with care |
| 3 | `claude/test-cafe` test restaurant, PR 137 | Built, GitHub's check passed, not reviewed. Conflicts with `dev` in `apps/api/src/server.ts` (imports) | Resolve, review `apps/api/test-cafe` and `scripts/release/test-cafe.mjs`. New docks are then listed in `apps/api/src/docks.ts` |
| 4 | `task/T-105` busy server | Built and reviewed. The two changes after the review were not looked at again | Merge `dev`, `pnpm check`, the load test, a review of the two changes, pull request |
| 5 | `task/T-120` ask first, the agreement form | Built, no pull request. Types and build failed in its last full check, probably because `pnpm install` was missing. Its browser tests never ran | As in its task file. It takes back T-065 on purpose (D-038) |
| 6 | `task/T-124` payments by guests | Built, no pull request. 2 test files fail, the cause of both is known | As in its task file |
| 7 | `claude/project-thread-mq1ie1` Razorpay's test keys | Two small commits: the test clock, and what the tries showed. No pull request | Review and merge. Autopay stays off: Razorpay refused the announcement of a monthly charge, see `docs/TRY-PAYMENTS.md` on that branch |

Then:

1. `pnpm check`, `pnpm pages` and every browser test on one commit of `dev`. Move `main` forward without force, tag `v1.2.0`, and put it live.
2. T-107 and T-076. Nothing is built for either.
3. T-121, T-122, T-123 (ideas are at the end of `T-094.md`), and T-125, T-126, T-127. No task files yet.
4. T-128, T-129, T-131, T-133, T-132, T-134, and T-130 last. Their task files are written.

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
