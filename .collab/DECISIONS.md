# Decisions

Dated and numbered. Only the orchestrator edits this file. A decision here wins over `docs/PLAN.md`.

| No. | Date | Decision | By |
|---|---|---|---|
| D-001 | 2026-12-28 | The GitHub repo stays public. Replaces "private" in the plan. Never push secrets, account emails, server details or customer data. | Owner |
| D-002 | 2026-12-28 | Flicker is the codename and the repo name. The README keeps the product name. Use Flicker everywhere else. | Owner |
| D-003 | 2026-12-28 | Agents may create, test and merge pull requests without asking. Production deploys, payments and accepting terms stay with the owner. | Owner |
| D-004 | 2026-12-28 | The screen files stay out of the repo and are indexed in `design/INDEX.md`, because they show real restaurant names and phone numbers. | Agent, can be changed |
| D-007 | 2026-12-28 | All 16 stage 0 tasks (T-002 to T-017) are approved to run without stopping. Screens are shown to the owner before they are built. | Owner |

## Waiting for the owner

**D-005 Web address.** The plan keeps Flicker's addresses under `anatomlabs.in`, which is in Soma's Cloudflare account. A tunnel cannot serve them from Flicker's own account.
- Recommended: give Flicker its own domain in its own Cloudflare account. It costs a yearly fee, and nothing depends on Soma.
- Free alternative: keep the address and pass server calls through the web pages. More parts to break, and it still needs a change in Soma's account.
- Needed before the first online test site, not before local building.

**D-006 Old acceptance tests.** They call the old app's addresses and cannot run on Flicker.
- Recommended: keep the golden bills exactly as they are. Rewrite the acceptance tests dock by dock with the same expected results, and list each one that is dropped with the reason.

## Open items from the plan (defaults apply until the owner decides)

| Question | Default |
|---|---|
| Round bills to nearest rupee? | Yes, editable |
| Kitchen before or after payment at counters? | Set per restaurant; pay first |
| First pilot restaurant | Not chosen |
| Is Flicker's ₹1,000 to 1,500 a month separate from Soma's costs? | Ask before anything paid |
| Must data stay in India? | Yes (Mumbai) |
| Meal plans detail | Plan before building |
