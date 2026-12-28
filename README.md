#Tabula

A modular restaurant platform: switchable "docks" on a small base. The owner created this repo with only this file. **Agents set up and build everything else.**

## Any agent, any tool: start here
The owner says: **"Read README.md and continue."**

1. `git fetch`. If `AGENTS.md` exists, read it and follow it. Ignore the rest of this file.
2. If not, do **First setup**.

## First setup (one agent only)
**Needed from the owner:** `TABULA_PLAN.md`, `PROJECT_INSTRUCTIONS.md`, `lessons-from-soma.md`, and read access to `tableos-fresh`. Screens can come later. If something is missing, ask for it and stop. Never write a plan from memory or guesswork.

1. Claim: create branch `dev` from `main`, commit `.collab/LEASE.md` (your tool, the person, expiry time), push. If the push is rejected, someone else is doing setup: stop.
2. Save the plan as `docs/PLAN.md`, the instructions as `AGENTS.md`, and a `CLAUDE.md` containing `@AGENTS.md`. Move the lease to a `coord` branch.
3. Create `.collab/` (STATUS, BOARD, DECISIONS, LESSONS, tasks/) and `design/INDEX.md`. Seed LESSONS from the generic entries in the lessons file.
4. Split the plan into `specs/`, one file for the base, each dock and admin.
5. Audit `tableos-fresh`, read-only: what can be reused, and what must be rewritten.
6. Write the stage 0 task files.
7. Report to the owner in short, plain words: what was set up, the audit result, the task list, and what only the owner can do. **Do not build features until the owner agrees.**

Commit and push after every step, and tick it off in `.collab/STATUS.md`, so another agent can resume if you stop. To resume an unfinished setup, check `coord` for an expired lease or no push for 2 hours, take over, and push. If your push is ever rejected, stop.

## Always
- No passwords, keys, account emails or real customer data in this repo or in chat.
- Never copy `.env` files or secrets from `tableos-fresh`.
- Never force-push.
- Only the owner deploys to production, pays, accepts terms and types secrets.
