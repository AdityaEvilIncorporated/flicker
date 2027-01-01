# The old app's acceptance tests, one by one

All acceptance tests of `tableos-fresh` (`tests/acceptance`) and what became of each (D-006, D-018).

- **Same**: rewritten for this app, with the same result
- **Changed**: rewritten, with another result. The reason is given
- **Later**: belongs to a feature that is not built yet, and has to be rewritten with it
- **Dropped**: will not come back. The reason is given

For Menu, QR ordering, Orders, Tables and Kitchen the authors compared every step, and the table shows their result.
For the rest, the present tests were found by what they say they check, not compared step by step. That belongs to
the release of those features. The golden bills are carried over unchanged and locked.

Two changes hold everywhere and are not repeated below. The server refuses with a short code, and the screen has the
sentence. There is no demo restaurant, so each test makes its own.

## The first five docks

"Acceptance" is `tests/acceptance.test.ts` of the dock.

| Old test | Now | Where, and why it changed |
|---|---|---|
| **menu-tables/menu** | | |
| owner creates a category and an item with variants and add-ons | Same | Menu, acceptance |
| CSV with bad rows returns 422 listing each error and changes nothing | Changed | Menu, acceptance. On the screen a person may fix rows, or go on without them. Tax rates are those of the law |
| CSV mixing variant and no-variant rows is rejected | Same | Menu, acceptance |
| valid CSV imports, stores 250.50 as 25050 and re-import updates in place | Same | Menu, acceptance |
| waiter can mark stock but cannot change the menu | Changed | Menu, acceptance. Managers may change the menu too |
| Import CSV button flow in the web app | Changed | `menu.spec.ts`. A preview of what changes comes before saving |
| **menu-tables/tables** | | |
| create table gets code, duplicate label (any case) is 409, rename keeps code | Changed | Tables, acceptance. The code is random: one that can be guessed lets anyone order from home |
| seeded tables: 30 DEMO tables with codes DEMO-T1.. | Changed | Tables, acceptance. Thirty tables are added in one go, there is no demo data |
| **orders-kot** | | |
| waiter orders 2 x Paneer Tikka with a note; table occupied; KOT sent | Changed | Orders and Kitchen, acceptance. A message to two stations has one number, so that all say the same one |
| item errors: out of stock and missing variant | Same | Orders, acceptance |
| cancelling a sent item needs a reason, prints a cancel ticket and frees an emptied table | Changed | Orders, Kitchen and Tables, acceptance. The table stays taken until a waiter frees it, as the plan says |
| move and merge | Changed | Orders and Tables, acceptance. A joined table stays with the party, because people sit there |
| Tables -> table -> Paneer Tikka -> Send to kitchen, and offline banner | Changed | `orders.spec.ts`, `offline-orders.spec.ts`. Work goes on without internet, where the old app stopped it |
| **qr-ordering** | | |
| public menu shows restaurant, table and stock; unknown code is 404 | Same | QR ordering, acceptance |
| place, accept and reject QR orders; sixth waiting order is refused | Same | QR ordering, acceptance |
| no heartbeat for over 120 s makes ordering unavailable | Changed | QR ordering, acceptance. Staff pause ordering themselves, and no till reports in |
| suspended restaurant: new orders blocked, open orders continue, QR unavailable | Changed | QR ordering, acceptance. Suspending closes everything at once, open orders too. They are there again afterwards |
| owner downloads a table QR as SVG | Changed | QR ordering, acceptance. The owner's screen draws and prints the code. A waiter is still refused |
| public menu with 200 items stays under 60 KB gzipped | Same | `apps/api/src/qr-release.test.ts` |

## The base, sign-up and the admin panel

| Old test | Now | Where, and why it changed |
|---|---|---|
| **auth-roles/admin** | | |
| password alone gives no session; a valid TOTP does | Changed | `auth.test.ts`. An emailed code instead of a password, and then the authenticator |
| wrong TOTP code and wrong password show the specified messages | Changed | `auth.test.ts`. No passwords |
| public sign-up is refused and creates no account | Changed | `signup.test.ts`. Owners sign up themselves here, and an admin approves. Nobody becomes an admin that way |
| unknown admin setup link shows the invalid-link message | Dropped | A superadmin adds a person by email. There are no setup links |
| **auth-roles/invite** | | |
| invite validation errors | Dropped | There are no invites: owners sign up |
| expired invite shows the expiry message | Dropped | As above |
| accepting the Fresh Bowl invite creates the owner; reuse is refused | Dropped | As above |
| **auth-roles/pos** | | |
| owner creates a terminal and switches to cashier PIN 1111 | Changed | `app.test.ts`, "an owner sets up a till". A person picks their name first. PINs that are easy to guess are refused |
| wrong PIN counts down, then lockout refuses even the right PIN | Same | `staff.test.ts` |
| permissions: waiter, manager and owner | Changed | `roles.test.ts`. The rights are those of the plan |
| owner sign-in with wrong password is refused with the specified message | Dropped | No passwords |
| owner creates staff; duplicate PIN is 409; waiter cannot manage staff | Changed | `staff.test.ts`. Two people may have the same PIN, because each picks their name first |
| **control-center** | | |
| create restaurant returns an invite link and the email note | Dropped | Owners sign up, and an admin approves |
| validation and conflicts | Changed | `signup.test.ts`. The owner types the legal details |
| checklist is live: a new restaurant starts at 0 of 5 and Tables turns Done by itself | Changed | `signup.spec.ts`, `practice.spec.ts`. The setup list is the owner's, and each dock adds its own steps |
| Demo Dhaba checklist shows Menu, Tables and Staff Done | Dropped | No demo restaurant |
| suspend blocks owner sign-in, reactivate restores it; owners cannot use admin routes | Same | `admin.test.ts`, `stage0-isolation.test.ts` |
| admin adds a restaurant through the web app | Changed | `signup.spec.ts`. The owner asks, and an admin approves |
| **control-center-v2** | | |
| dashboard lists every restaurant with live health and totals; search, filter and sort work | Changed | `admin.test.ts`. No sales or orders: the admin side cannot read a restaurant's data |
| detail overview: outlets, staff counts, invites, notes and activity | Changed | `admin.spec.ts`. Requests, prices and payments. No staff counts, for the same reason |
| bulk suspend and reactivate with a reason, one audit entry per change | Changed | `admin.test.ts`. One restaurant at a time |
| support role: reads and views as owner, refused super-admin actions | Changed | `admin.test.ts`. Admins with chosen rights. Seeing a restaurant needs a reason, is logged on both sides, and ends |
| admin accounts: add support admin with a setup link; cannot change yourself | Changed | `admin.test.ts`. No link. The last superadmin always stays |
| **onboarding-v2** | | |
| one-click create: restaurant, outlet, template menu and tables, plan, invite with QR and WhatsApp link | Dropped | Owners sign up and set up themselves |
| drafts are prepared before the visit and invite nobody until Create | Dropped | As above. An owner can prepare while they wait: `preparing.test.ts` |
| resend keeps the link; regenerate stops the old one; both are in the admin audit log | Dropped | No invites |
| templates: five built in with sample menus; only super admins change them | Dropped | No templates. A menu is uploaded from a file |
| **database** | | |
| backups status: last automated backup, export, check and drill with green/amber/red and alerts | Changed | `backup-report.test.ts`, `backups.test.ts`. The time and result of the last runs, and an alarm |
| support admins can read backups; owners and signed-out callers cannot | Changed | `backup-report.test.ts`. An owner sees when their data was last saved. A manager or waiter does not |
| **schema-seed** | | |
| seed matches the contract | Dropped | No demo data |
| seed is idempotent | Dropped | As above |
| row-level security: the app role sees nothing without a tenant | Same | `connect.test.ts`, `separation.test.ts` |
| row-level security: a tenant cannot read or write another restaurant | Same | `separation.test.ts`, and for the five docks together `first-docks.test.ts` |
| PIN hashes are salted and verify | Same | `staff.test.ts` |
| SQLite migrations create the tenant tables and seed DEMO | Dropped | There is no PC in the restaurant with a database of its own |
| **skeleton** | | |
| health and version | Same | `app.test.ts` |
| both localhost and 127.0.0.1 answer | Dropped | It was about running on a person's own PC |
| GET ${p} serves the web app titled TableOS | Changed | `scripts/release/e2e/pages-check.test.mjs`. Another name, and four sites |
| favicon is served | Dropped | It checks nothing that can go wrong for a restaurant |
| unknown API route is a JSON 404 | Same | `app.test.ts` |
| db:migrate is idempotent and records each migration once | Same | `migrate.test.ts` |
| money formatting helpers | Same | `packages/money`, carried over with its own tests |
| **go-live** | | |
| dry run creates nothing, lists resources and the exact closing line | Dropped | The server is set up by other scripts, on another kind of machine: `scripts/release`, `docs/LAUNCH.md` |
| dry run total equals the sum of the per-resource costs | Dropped | As above |
| missing --project exits 2 | Dropped | As above |
| apply runs create commands in order, ending with migration job then deploy, and smoke checks | Dropped | As above |
| second apply skips existing resources and still deploys and smoke-checks | Dropped | As above |
| teardown requires a matching --confirm and never deletes the project | Dropped | As above. No script here removes the server |
| update without --apply only prints the plan | Dropped | As above |
| dry run names every resource and never deploys without both IDs | Changed | `edge.test.mjs`. It deploys nowhere without naming the account, and never without a person |
| smoke checks pass against the running app | Same | `smoke.test.mjs` |
| smoke checks against a closed port exit 1 naming the URL | Changed | `smoke.test.mjs`. It fails when something that must be there is missing |
| public menu for an unknown code is the 404 the smoke check expects | Same | QR ordering, acceptance |

## Bills, payments and printing

Billing and Printing are being built. These are checked in full when they are released.

| Old test | Now | Where, and why it changed |
|---|---|---|
| **billing-payments** | | |
| simple GST bill: totals, invoice number, billed table is locked | Changed | `golden-day.test.ts`, `bills.test.ts`. A table can order again after its bill, and that gets a bill of its own |
| 10 % discount with approval; cashier alone is refused | Changed | `golden-day.test.ts`, `bills.test.ts`. A PIN is needed above a limit that the restaurant sets |
| waiter cannot issue bills | Same | `bills.test.ts` |
| ten simultaneous bills get consecutive invoice numbers; FY restarts in April | Changed | `numbers.test.ts`. Each device has a series of its own, so that it can bill without internet. The CA approved it |
| split cash + UPI payment pays the bill and frees the table; overpayment refused | Later | Payments (D04). A waiter will free the table |
| void rules and renumbering | Changed | `bills.test.ts`. The rule about part payments comes with Payments (D04) |
| refund limits and the approvals log | Same | `bills.test.ts` |
| **print-jobs** | | |
| KOT and bill jobs are printed in virtual mode; reprint is marked | Same | `docks/printing/tests/printing.test.ts` |
| escpos endpoint returns bytes starting ESC @ | Same | `slips.test.ts`, `escpos.test.ts` |
| network mode without a Windows app fails the job, keeps the order, and Retry works after switching back | Changed | `printing.test.ts`. A slip waits for a device that can print it |
| test print, permissions and IP validation | Same | `printing.test.ts`, `escpos.test.ts` |
| failed job on /prints shows its error and a Retry button | Later | The screens of Printing (D07) |
| print job preview exposes "80 mm print preview" with the job lines | Later | The screens of Printing (D07) |
| **escpos** | | |
| bill encoding framing and rendering | Same | `packages/money`, carried over |
| KOT, cancel ticket and reprint documents | Same | `packages/money`, `slips.test.ts` |
| network transport delivers exact bytes and reports a refused connection | Later | The Print Helper (D07) |
| virtual transport writes .bin and .txt | Dropped | It was for trying the old app without a printer |
| receipt preview exposes "80 mm print preview" with the given lines | Later | The screens of Printing (D07) |

## Shifts, reports and the PC in the restaurant

The old app put a PC in the restaurant that went on without internet. Here each device does that itself.

| Old test | Now | Where, and why it changed |
|---|---|---|
| **shifts-reports** | | |
| open once, payments and refunds feed the expected cash, close shows the difference | Kept | `docks/shifts/tests/shifts.test.ts` |
| Shift screen: close shift shows Shift closed | Later | Shifts and cash (D09) |
| daily sales, payment mix, tax totals and top items over a range | Kept | `docks/billing/tests/sums.test.ts` adds up the golden day, `docks/reports/tests/reports.test.ts` the rest |
| top items list variants separately | Kept | `apps/web/e2e/docks/reports.spec.ts` |
| waiter is refused; manager is allowed | Kept | `docks/reports/tests/reports.test.ts` |
| **hub** | | |
| connect gives the DEMO snapshot; a second hub is refused; cloud turns view-only | Dropped | No PC in the restaurant |
| hub verifies PINs offline of the cloud | Changed | `packages/station/offline`. Each device checks PINs itself |
| full flow works with the cloud unreachable; adding an item is fast | Changed | `offline-orders.spec.ts`, `offline-tables.spec.ts`, `offline-kitchen.spec.ts`, on each device |
| phones need the pairing code; a wrong code is refused; then PIN works | Changed | `staff.test.ts`. An owner sets a device up by signing in with email |
| data survives a hard kill | Changed | `offline-orders.spec.ts`. The browser is closed and opened again |
| network printing sends the exact KOT bytes; refused connection fails and Retry succeeds later | Later | The Print Helper (D07) |
| billing PC takes an order offline-capable; a phone pairs with the code and signs in by PIN | Changed | `offline-orders-two.spec.ts`. Two devices without internet, and records passed by QR |
| billing PC: send to kitchen, bill, record a cash payment and close the shift | Later | `offline-billing.spec.ts` has the bill. Payments and shifts are D04 and D09 |
| **hub-sync** | | |
| offline bills sync later with the same invoice numbers and totals | Same | `docks/billing/tests/offline.test.ts` |
| pushing the same batch twice changes nothing | Same | `docks/billing/tests/offline.test.ts`, and each dock's `offline.test.ts` |
| price changes and suspension flow from the cloud to the hub | Changed | `menu-public.spec.ts`, `admin.test.ts`. Open screens are told at once |
| QR orders relay to the hub and the decision flows back | Dropped | No PC in the restaurant |
| at most 14 backups; restoring a backup blocks billing until a sync, then numbering continues past the cloud | Changed | `numbers.test.ts`, `restored.test.ts`. The server is what is restored, and no number on paper is given out again |
| replacement PC restores synced data, continues numbering, and the old PC is disconnected | Changed | `numbers.test.ts`, `staff.test.ts`. A new device gets a series of its own, and a removed one stops at once |
