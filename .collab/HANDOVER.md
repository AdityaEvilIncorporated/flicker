# Handover to the next lead

Written 28 December 2026 by the outgoing lead (Claude). Everything needed to carry on is in this repo or listed under "Not in the repo". Work happens on `dev`. The `main` branch holds only the README, so do not follow its "First setup" steps: that work is done.

## Take the lead

1. Work in your own clone, on `dev`. Read `AGENTS.md`, this file, `STATUS.md`, `BOARD.md` and `DECISIONS.md`.
2. On the `coord` branch, put your name and an expiry about 4 hours away in `.collab/LEASE.md`, commit and push. If the push is rejected, somebody else has it: stop. Renew it before it expires.
3. Follow "What to do first" in `STATUS.md`.

## How the lead works

- One task, one branch, one pull request into `dev`. Merge when the GitHub `check` is green, the branch is up to date with `dev`, and an agent that did not write it has reviewed it. With one agent, do the review in a fresh session that has not seen the work. Every open stage 0 task touches security, data or sync, so each needs that review.
- GitHub checks pull requests only, not `dev`. Run `pnpm check` on `dev` after each merge.
- After each merge, update the task file, `BOARD.md` and `STATUS.md` on `dev`.
- Side-by-side tasks need separate worktrees or clones, and at most 4 tasks are being built at once, counted across all agents and tools together (D-020, "The limit of 4" in `AGENTS.md`). Do not claim tasks in bulk: on 28 December eight were claimed at once and none was started.
- Show the owner screens before building them. Stage 0 is otherwise approved to run without stopping (D-007).
- Tasks after stage 0 are not written or approved yet.

## Things that are easy to miss

- UI work uses `@flicker/ui` (`packages/ui/README.md`), with the app wrapped in `ToastProvider`. Run `pnpm --filter @flicker/web a11y` after UI changes, because GitHub does not run it.
- `packages/db/README.md` explains how to use the databases and add a table. Migrations are numbered plain SQL with our own small runner, not Drizzle Kit. Use only the numbers the board gives your task.
- No database role can create a restaurant yet. T-015 or T-016 must add that right, and any new role goes in `ROLES` in `packages/db/src/setup.ts`.
- T-009 must decide where docks keep their migrations. The runner reads one folder per database today.
- Large objects in Postgres are banned by a rule in the database README only; no check catches them.
- The carried bill code and its tests are locked by checksums in `packages/money/locked-tests.json`. Never change either to make a test pass.
- Tax-inclusive receipts need an "included in price" label. See `specs/D03-billing-and-gst.md`.
- `tableos-fresh` was audited at commit `737dac8`. Findings are in `docs/AUDIT-tableos-fresh.md`.
- Node 24 is needed. The `/opt/node24` path in `AGENTS.md` is for Claude's cloud machines only.

## Not in the repo

| What | Where | Why |
|---|---|---|
| Screens zip, `stitch_tabula_restaurant_design_system.zip` | The Claude project's Library. The owner must save it to `~/Flicker/start/design/` on the Mac | Real restaurant names and phone numbers (D-004) |
| Product address and name (`$BASE`) | Vault item `flicker/public` | D-005 |
| DNS prompt for Soma | The Claude project's Library, `address/soma-dns-prompt.md`. The owner runs it in Soma | It names the address |
| Passwords and keys | Bitwarden, through `scripts/secret.sh`. The owner unlocks it with `flicker-unlock.command` on the Mac's Desktop | Never in git |
| `lessons-from-soma.md` | With the owner | Only entries that apply here were copied to `LESSONS.md` |

The prompts for missing screens are in `design/missing-screen-prompts.md`. The owner runs them in Google Stitch and returns the results. Then update `design/INDEX.md`, and keep the files out of the repo.
