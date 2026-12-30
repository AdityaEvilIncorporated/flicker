# Handover

## Two Claudes side by side (30 December 2026)

Written by the lead at 13:10 IST. The owner starts a second Claude at about 13:50 IST. It has only this repository, so everything it needs is here or in the files named here.

**Who does what**

- **The lead** holds the lease, starts the reviews, merges into `dev`, and alone edits the board, the status and the decisions.
- **The second Claude** builds one task at a time, as named below, and opens a pull request. It does not merge, does not review its own work, and does not edit `.collab/` except its own task file.

**Set aside for the second Claude, in this order**

1. T-089, punch card records and rules.
2. T-091, print jobs and rules. Claim it only when the pull request of T-089 is open.

Both are new folders, so they clash with nothing. After that, read this section again on `dev`: the lead writes the next task here. If there is none yet, stop and say so. Findings on an open pull request come before new work.

Everything else that is open belongs to the lead's threads. Do not claim it, even if the board says "Open".

**How to work**

1. Read `AGENTS.md`, this section and the task file. In a cloud session run `export PATH=/opt/node24/bin:$PATH` if that folder exists; otherwise install Node 24.
2. `git fetch`. If `.collab/PAUSE` exists on `dev`, stop. Count the "Claimed" rows on the board together with the `task/` branches that were claimed since: at 4, wait.
3. Push `task/T-089` from `dev` with a claim commit that fills in "Claim" in the task file. If the push is rejected, it is taken.
4. Push after each working step, at least every 30 minutes. Run `pnpm check` before opening one pull request into `dev`. Say in it what was tested, what was not, and which files outside the scope were touched.
5. The lead sees the pull request and has it reviewed by an agent that did not write it. Findings come as a comment on the pull request. Fix them on the same branch.
6. If you can work only under a branch name that your environment gives you, use it, and write the task number in the title of the pull request.

**When the second Claude becomes the lead**

Read `.collab/LEASE.md` on the `coord` branch. The lead renews it every few hours while it works. If the time in it has passed, the lead has stopped: write your name and a time about 3 hours away, commit and push. If that push is rejected, somebody else has it. Then "Take the lead" and "How the lead works" below apply to you, together with these:

- Merge only what has been approved by an agent that did not write it, at that exact commit, with `pnpm check` passing on it merged with `dev`, and GitHub's check green. For a review, start a fresh session that has not seen the work.
- Write down in `STATUS.md` which commit each approval is for. Never say that something was reviewed when it was not.
- Never deploy to production, and name no release. Only the owner deploys.
- When the first lead comes back and the lease is yours, it works as the second Claude until your lease ends.

## For the next lead

Written 28 December 2026 by the outgoing lead (Claude). Everything needed to carry on is in this repo or listed under "Not in the repo". Work happens on `dev`. The `main` branch holds only the README, so do not follow its "First setup" steps: that work is done.

### Take the lead

1. Work in your own clone, on `dev`. Read `AGENTS.md`, this file, `STATUS.md`, `BOARD.md` and `DECISIONS.md`.
2. On the `coord` branch, put your name and an expiry about 4 hours away in `.collab/LEASE.md`, commit and push. If the push is rejected, somebody else has it: stop. Renew it before it expires.
3. Follow "What to do first" in `STATUS.md`.

### How the lead works

- One task, one branch, one pull request into `dev`. Merge when the GitHub `check` is green, the branch is up to date with `dev`, and an agent that did not write it has reviewed it. With one agent, do the review in a fresh session that has not seen the work. Every open stage 0 task touches security, data or sync, so each needs that review.
- GitHub checks pull requests only, not `dev`. Run `pnpm check` on `dev` after each merge.
- After each merge, update the task file, `BOARD.md` and `STATUS.md` on `dev`.
- Side-by-side tasks need separate worktrees or clones, and at most 4 tasks are being built at once, counted across all agents and tools together (D-020, "The limit of 4" in `AGENTS.md`). Do not claim tasks in bulk: on 28 December eight were claimed at once and none was started.
- Show the owner screens before building them. Stage 0 is otherwise approved to run without stopping (D-007).
- The owner asked on 28 December to go on until the project is finished. Follow the build order in `specs/release.md`.

### Things that are easy to miss

- UI work uses `@flicker/ui` (`packages/ui/README.md`), with the app wrapped in `ToastProvider`. Run `pnpm --filter @flicker/web a11y` after UI changes, because GitHub does not run it.
- `packages/db/README.md` explains how to use the databases and add a table. Migrations are numbered plain SQL with our own small runner, not Drizzle Kit. Use only the numbers the board gives your task.
- No database role can create a restaurant yet. T-015 or T-016 must add that right, and any new role goes in `ROLES` in `packages/db/src/setup.ts`.
- T-009 must decide where docks keep their migrations. The runner reads one folder per database today.
- Large objects in Postgres are banned by a rule in the database README only; no check catches them.
- The carried bill code and its tests are locked by checksums in `packages/money/locked-tests.json`. Never change either to make a test pass.
- Tax-inclusive receipts need an "included in price" label. See `specs/D03-billing-and-gst.md`.
- `tableos-fresh` was audited at commit `737dac8`. Findings are in `docs/AUDIT-tableos-fresh.md`.
- Node 24 is needed. The `/opt/node24` path in `AGENTS.md` is for Claude's cloud machines only.

### Not in the repo

| What | Where | Why |
|---|---|---|
| Screens zip, original design system | The Claude project's Library. The owner must save it to `~/Flicker/start/design/` on the Mac | Real restaurant names and phone numbers (D-004) |
| Product address and name (`$BASE`) | Vault item `flicker/public` | D-005 |
| DNS prompt for Soma | The Claude project's Library, `address/soma-dns-prompt.md`. The owner runs it in Soma | It names the address |
| Passwords and keys | Bitwarden, through `scripts/secret.sh`. The owner unlocks it with `flicker-unlock.command` on the Mac's Desktop | Never in git |
| `lessons-from-soma.md` | With the owner | Only entries that apply here were copied to `LESSONS.md` |

The prompts for missing screens are in `design/missing-screen-prompts.md`. The owner runs them in Google Stitch and returns the results. Then update `design/INDEX.md`, and keep the files out of the repo.
