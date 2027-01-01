# Decisions

Dated and numbered. Only the orchestrator edits this file. A decision here wins over `docs/PLAN.md`.

| No. | Date | Decision | By |
|---|---|---|---|
| D-001 | 2026-12-28 | The GitHub repo stays public. Replaces "private" in the plan. Never push secrets, account emails, server details or customer data. | Owner |
| D-002 | 2026-12-28 | Flicker is the codename and the repo name. The README keeps the product name. Use Flicker everywhere else. | Owner |
| D-003 | 2026-12-28 | Agents may create, test and merge pull requests without asking. Production deploys, payments and accepting terms stay with the owner. | Owner |
| D-004 | 2026-12-28 | The screen files stay out of the repo and are indexed in `design/INDEX.md`, because they show real restaurant names and phone numbers. | Agent, can be changed |
| D-005 | 2026-12-28 | Flicker keeps an address under `anatomlabs.in` (`$BASE`), not a new domain. A tunnel cannot serve it from Flicker's own Cloudflare account, so browsers call the server through the web pages at the same address, never the tunnel directly. Details in `specs/architecture.md`. Prove it with one blank page before printing any QR. | Owner chose the address |
| D-007 | 2026-12-28 | All 16 stage 0 tasks (T-002 to T-017) are approved to run without stopping, side by side where they do not need each other. Screens are shown to the owner before they are built. | Owner |
| D-008 | 2026-12-28 | Managers may also manage devices (name, remove, idle lock) and switch approved docks on and off, so that the manager on duty can stop a lost device. Approving a dock stays with the platform. | Agent, can be changed |
| D-009 | 2026-12-28 | The site goes live once stage 0 is complete, and features are built at the same time. The production deploy itself stays with the owner. | Owner |
| D-010 | 2026-12-28 | The staff app's own screens (T-032 dock screens, T-033 sign-in and settings) count as stage 0, because a restaurant that signs up would otherwise have nothing to open. T-034 (offline, backup and alert screens) may follow after going live. | Agent, can be changed |
| D-011 | 2026-12-28 | The screens are design examples only. Follow them for layout and look, never for wording, legal terms, promises, prices or facts. Legal terms come from the owner. | Owner |
| D-012 | 2026-12-28 | Launch without PgBouncer, which the plan names. One API process with a fixed number of connections does not need it, and it is one less thing to run. Add it if a second process is ever needed. | Agent, can be changed |
| D-013 | 2026-12-28 | QR ordering (D08) needs Menu (D01). It is the only feature that needs another. Switching on QR ordering also switches on Menu. | Owner |
| D-014 | 2026-12-28 | Any task may edit the extra files it needs without asking the owner. It lists them in the pull request. Every change is still reviewed by a separate agent before it is merged. Locked tests, golden bills, secrets and production stay off limits. | Owner |
| D-015 | 2026-12-28 | Offline PINs (T-011): a device keeps, for 14 days, only 1 of 256 values made from a PIN. There are ten wrong tries in all without the internet, and then only a PIN checked by the server helps. The server is always asked first when it answers. What remains: someone with a copy of the files and the device could work out a PIN by asking the server slowly, about 5.5 hours at most. | Agent, reviewed, can be changed |
| D-016 | 2026-12-28 | Calls between docks (T-030, T-031) have three kinds of caller: signed-in staff, a diner, and the restaurant itself from an event; each call lists who may use it. Looking up existing records still works when a dock is off or stopped; calls to start something new from it (menu, prices, table list) answer "not available". A diner's scan never opens a table's sitting; staff do, or a first order accepted by its confirmed online payment. A combo stops selling when a part it must have is sold out, and so does an item when a choice it requires has nothing left to choose. | Agent, can be changed |
| D-017 | 2026-12-28 | The owner approved the draft privacy, terms and refund pages for the time being, and wants to edit them and the business details later from the admin panel. They are stored in the database, never in this public repo (T-024). | Owner |
| D-018 | 2026-12-28 | Settles D-006. The old acceptance tests are rewritten dock by dock with the same expected results. A different result is used only where Flicker needs one, and each is listed with its reason in the pull request. Golden bills stay untouched. | Owner |
| D-019 | 2026-12-28 | Calls between docks, after the review of T-031: freeing a table and saving an order on it both take one lock on the sitting first, through the base. A repeat of a saved change gets its remembered answer even if the other dock has been switched off since. See T-064. | Agent, can be changed |
| D-020 | 2026-12-28 | At most 4 tasks are being built at once, counted across all agents together, Antigravity included. Finish and merge before claiming more, and never claim tasks in bulk. Only the owner can raise it. | Owner |
| D-021 | 2026-12-29 | Each restaurant chooses where diners' orders go, apart for table and takeaway: WhatsApp (the basic setup), or straight to the app. The app needs QR ordering for tables, and Orders for takeaway (T-050). A diner is never offered both for one meal, so nothing arrives twice. | Owner |
| D-022 | 2026-12-30 | From about 13:50 IST on 30 December a second Claude works beside the lead. How they share the work is in `.collab/HANDOVER.md`. The limit of 4 (D-020) counts both together. | Owner |
| D-023 | 2026-12-30 | When a restaurant closes its account, it gets a copy of all its bills, and after 90 days everything is deleted, bills too, except our own invoices to it. This is the one exception to "never delete bills", and only for a closed restaurant (T-076). | Owner |
| D-024 | 2026-12-30 | Version one goes to `main` with a tag and then live: everything merged and reviewed by then. Ordering in the app stays switched off in it (T-083) until T-086 is live. The owner's own cafe is the first pilot and settles O-7. | Owner |
| D-025 | 2026-12-30 | The new look is agreed: public site, loading, missing and down pages, and calmer screens inside the apps (T-101 to T-103). It must not look machine-made. The menu look (T-078), the billing screens (T-093) and the screens of T-077, T-081 and T-083 are agreed as drawn. In words: `design/AGREED-SCREENS.md`. | Owner |
| D-026 | 2026-12-30 | Restaurants will pay us through Razorpay: card autopay first, UPI autopay behind a switch, single payments, a setup cost, and a price of its own for each feature and restaurant. Agreed as drawn, with one setup cost for each restaurant and a "Start setup" step (T-098 to T-100). | Owner |
| D-027 | 2026-12-30 | A split is one bill with one number and a share for each person. Bill numbers may have gaps, with a list that explains them. A refund by a GST-registered restaurant needs a numbered credit note (T-096). From research, not yet confirmed by a CA. | Agent, can be changed |
| D-028 | 2026-12-30 | A restaurant accepts the terms, and the prices the admin sets, before it can use anything, and again when they change (T-082). | Owner |
| D-029 | 2026-12-30 | A waiter has only what they need; the table is in T-109. Usage is easy and simple. | Owner |
| D-030 | 2026-12-30 | Razorpay is built now, with test keys only (T-099, T-100). Opening the account, its terms and switching on real charges stay with the owner. | Owner |
| D-031 | 2026-12-30 | The roles as built in PR 119 (T-109) are approved. | Owner |
| D-032 | 2026-12-30 | Ordering in the app stays off for everyone until a backup has been restored as a test and real phones have been tried. | Lead, can be changed by the owner |
| D-033 | 2026-12-30 | The payment account is shared with another product. Only test keys for now, our orders carry a mark, and no key is ever made anew. | Owner, as the coordinator passed it on |
| D-034 | 2026-12-30 | Keep usage low, ask few questions, and decide yourself what can be undone. Paying, terms with outside companies and production stay with the owner. | Owner |
| D-035 | 2026-12-30 | While the owner is away, the recommended option is taken without asking, also for new screens; it is written down here and shown afterwards. Screens stay simple. Production, paying and terms stay with the owner. | Owner, as the lead reads it |
| D-036 | 2026-12-31 | No `v1.0.1`: the faults of the first real meal go into `v1.1.0`, which waits for T-106, T-110 and T-113. | Lead, can be changed by the owner |
| D-037 | 2026-12-31 | Everything finished goes from `dev` to `main` and from there live, by agents too, each time all checks pass. This replaces "only the owner deploys" (D-003, D-034). Paying and terms with outside companies stay with the owner. | Owner |
| D-038 | 2026-12-31 | Before approval a restaurant can only ask for things. It adds no menu or anything else. The admin fills in the agreement while approving, and the owner accepts everything at sign-in (T-120). Replaces the setup while waiting of T-065. | Owner |
| D-039 | 2026-12-31 | GSTIN and FSSAI numbers are optional, with friendly hints and light checks only. A bill that needs a GSTIN by law still asks for it. | Owner, the last sentence is the lead's |
| D-040 | 2026-12-31 | All 22 features are built now, with one made-up test restaurant that has every one of them. Bar, prize games and prepaid meals stay "coming soon" for real restaurants until a CA or lawyer has looked at them (`specs/money.md`). | Owner, the last sentence is the lead's |
| D-041 | 2026-12-31 | A new Claude takes over the lead and goes on from here. The old lead stopped, saved everything and gave the lease back. | Owner |
| D-042 | 2027-01-01 | The public features page calls something ready only when it is live and was tried. Billing is ready. Printing stays "being built" until it was tried on a real printer, and Payments until real charges are on (PR 155). | Coordinator |
| D-043 | 2027-01-01 | There is no separate role for riders. Waiters and everybody at the counter can carry. A rider sees a name, number and address only for a run that is with them now (PR 159). | Build thread, after review |
| D-044 | 2027-01-01 | Catering stays "coming soon" for real restaurants until the accountant has settled the GST rate for an event and the paper for an advance. | Coordinator |
| D-045 | 2027-01-01 | Cash for something that is no bill (an account, prepaid credit, meal plans, catering) goes to the drawer through `recordCash` in Payments. Bar keeps its own list, which Shifts reads, because Bar also works without Payments. | Lead, after review |
| D-046 | 2027-01-01 | The public site of `v1.2.0` goes out even if Billing is not "Live" in the real price list. What the site says and what sign-up offers differ on the live version already, and the sites should follow the server at once. | Coordinator |
| D-047 | 2027-01-01 | What a restaurant pays differs from restaurant to restaurant. Its prices are set while its request is being approved. | Owner |
| D-048 | 2027-01-01 | Ordering in the app may be on for everyone now, before the tries on real phones (changes D-032). Every restaurant on the live server is a test one, the pilot too, so a release needs no gap between meal hours until a real one starts. | Owner |
| D-049 | 2027-01-01 | The restore of a backup refuses good copies since the new docks: its last check trips over how Postgres writes two rules again, and over five tables that refuse a change on purpose. The data itself comes back complete. `v1.3.1` goes out all the same, because `v1.3.0` has the same fault and only made-up data is on the server. The mend (T-139) comes first in `v1.3.2`. No real restaurant is approved before that is live and a full restore has passed. | Coordinator |
| D-050 | 2027-01-02 | No punch card in Google Wallet or Apple Wallet: the owner dropped it. PR 193 is closed without merging and its branch is kept. Guests get an easy way to the card from the page at their table instead. | The owner |

## Waiting for the owner

- **Razorpay:** the account with its terms, the keys, and later switching real charges on (D-030).
- **The legal texts:** a lawyer has not checked them.
- **Ordering in the app after March 2027.** A proposal, not decided: switch it off on 31 March 2027 unless it is clear by then what the new tax law means for it. WhatsApp orders would stay. The switch is there (T-083).
- **For the CA:** may bill numbers have gaps, do refunds need numbered credit notes, and does the written advice hold after 1 April 2027.

**D-006 Old acceptance tests.** They call the old app's addresses and cannot run on Flicker.
- Recommended: keep the golden bills exactly as they are. Rewrite the acceptance tests dock by dock with the same expected results, and list each one that is dropped with the reason.

## Open items from the plan (defaults apply until the owner decides)

| Question | Default |
|---|---|
| Round bills to nearest rupee? | Yes, editable |
| Kitchen before or after payment at counters? | Set per restaurant; pay first |
| First pilot restaurant | The owner's own cafe (D-024) |
| Is Flicker's ₹1,000 to 1,500 a month separate from Soma's costs? | Ask before anything paid |
| Must data stay in India? | Yes (Mumbai) |
| Meal plans detail | Plan before building |
