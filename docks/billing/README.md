# Billing and GST (`billing`)

Dock number 3. Table prefix `dk_billing_`. Bills, their numbers, tax rules, voids, refunds, splits and
the service charge. Payments takes the money: the bill page has the place `billing.pay` for it.

Works alone: staff type the items. With Orders, the lines, prices and taxes come from the order. When it
is off, no bill can be made or changed, and old bills stay readable.

## Rules

- A bill is never changed or deleted. The database refuses it, for the owner of the tables too. A void,
  a refund, a service charge taken off and a split are rows of their own that point to the bill
- All amounts come from `@flicker/money`. The screen sends the total it shows, and if that is not what
  the bill comes to, nothing is saved (`total_changed`)
- A bill keeps copies: names, prices, taxes, and which business details and tax rules it was made with.
  Rules are added, never changed, and the newest count for new bills
- No bill before the restaurant is approved and has given its legal details (`legal_details_needed`), or
  before the owner or a manager has set the tax (`tax_not_set`). Who has a GSTIN bills as `regular` or
  `composition`, who has none as `unregistered`
- An order's line is on one bill that counts. The database refuses a second. Voiding frees it. Items
  added to an order later go on a second bill
- Practice orders get no bill, also not with a manager's yes
- The service charge is off on every bill. `serviceCharge: { agreedAt }` adds it once the diner agreed;
  who added it and when are kept. `POST /bills/:id/service-charge/off` is for everyone on the staff, the
  kitchen too, without a PIN
- A discount needs a reason. Above the percent that the restaurant sets it needs `discounts.give`
- A void is possible only in the month (India) in which the bill was made (`month_over`), and never beside
  a credit note (`has_credit_note`). After that, refund the bill. A correction is a void too
- A void needs `bills.void`, a refund `payments.reverse`. A manager may do both alone; a cashier needs
  their PIN for that bill (void) or that refund's own id, and the exact amount
- A correction voids the old bill and makes the new one together, or neither
- A split says who pays how much of one bill. It stays one bill with one number. The parts are exactly
  what is to be paid; the service charge and the rounding are shared out like the food

## Credit notes

Only for a tax invoice, so only for a restaurant with a GSTIN (`regular`). Without GST a refund stays
as it is, with no note. From research on section 34 and rule 53(1A), not confirmed by a CA.

- Each refund makes one in the same transaction, and so does a service charge taken off after the bill.
  `creditNotes` on the bill has its number, day, taxable value, rates and taxes. The rest of what the law
  wants on it (both parties, the bill's number and date) is on the bill
- `POST /bills/:id/refunds` with `lines` makes those lines smaller. Without, the refund comes from all
  lines in proportion, and from the service charge last, so that it can still be taken off. Each amount
  is with its tax
- When nothing is left to pay after a refund, its note has all that is left of the bill, with the
  rounding. The lines of a bill that was rounded down are a few paise more than the bill, so to give
  every line back, send what is left to pay without `lines`. The screen does that
- `@flicker/money` (`credit.ts`) works out the tax from the bill's own amounts. All notes of a bill add up
  to exactly the bill, line by line and tax by tax, and the database refuses more
- **Numbers**: `C-A/2627/000001`, a series for each device, `C-0` for an owner without one. The server counts
  them, because a note is made only there, so there are no gaps. After a restore each device gets a new series
- A note is dated when the server makes it. A charge taken off without internet gets its note on arrival
- A refund from before there were notes stops the next one on that bill (`refund_without_note`). No
  restaurant with a GSTIN had one

## Guests with a GSTIN

`buyer` on a new bill, also one made without internet: name, address and GSTIN, all three. The form of
the GSTIN and its check digit are checked, not whose it is. Without GST registration it is refused
(`buyer_needs_gst`). Every tax invoice has `serviceCode`: 9963, or 996331, which the owner chooses in
"Bills and tax" above Rs 5 crore of sales a year (Notification 78/2020). It is part of the tax settings, so a
bill keeps the one it was made with. Tax stays CGST and SGST for a guest from
another state too, because a meal is taxed where it is served.

**Kept when a customer is deleted.** The law wants these details on the invoice (rule 46) and the invoice
kept for 72 months after the year's return (section 36). A bill has no link to a customer, and the details
are typed for that bill only. They are never in the activity log.

## Read-only (not paid for)

- Still possible: a bill for an order that was begun before that moment, a split, taking the service
  charge off, and a void or refund with the same approval as always. `begunAt` of the order
  decides: for a guest's order that is when the guest sent it, not when staff accepted it
- Refused (`read_only`): typed items, newer orders, and a service charge or discount that the
  newest bill for the same food did not have, also after a void
- A bill made without internet before the moment is always saved. A later one follows the same rules,
  and what they refuse is held (`read_only`) until the feature is paid for again

## Numbers

`A/2627/000001`: the series, the financial year in India, and a count. Never more than 16 characters.

- **The device counts by itself, also with internet.** Only it knows the bills it has not sent yet. It
  asks `POST /numbers/mine` when it starts, says what it remembers, and goes on from the higher of its
  own last number and the server's. Save the number on the device before showing the bill
- **A device keeps its last number for each year**, and sends the one for the current year. If it sends a
  later year than the server's, its clock ran ahead and it gets a new series
- The first series of a device is its own letters. A browser that lost its memory gets the letters with a
  code for the hour behind them, such as `A7KQ`, because nobody can say what is already on paper
- After the database is put back from a backup (`app.was_restored()`), a device that remembers goes on
  with its series, and every other one gets a code. The server then never gives out plain letters again
- Gaps are allowed. A number is refused when it is taken, not above the last one (with internet), of
  another year, or of another device's series

## Routes, under `/api/docks/billing`

The bodies are in `api/input.ts`. A refusal is `409 { refusal: { reason } }`.

| Route | Who | |
| --- | --- | --- |
| `GET /tax`, `POST /tax` | `payments.collect`, `docks.manage` | tax type, rounding, discount limit, service charge |
| `POST /numbers/mine` | `bills.issue`, on a device | its series, last number, and the rules and details to work without internet |
| `GET /numbers/used?month=2026-12` | `reports.view` | for each series: first, last, issued, voided, and missing numbers with a reason |
| `POST /preview` | `bills.issue` | what the bill would be |
| `POST /bills` | `bills.issue`, on a device | makes a bill, or corrects one |
| `GET /bills` | `bills.issue`, or `payments.collect` with `orderId` | `day`, `orderId`, `after`, `limit` |
| `GET /bills/:id` | `payments.collect` | |
| `GET /billed?orders=a,b` | `payments.collect` | which lines of these orders are on a bill that counts |
| `POST /bills/:id/void`, `/refunds` | `bills.issue` | with a manager's approval |
| `POST /bills/:id/service-charge/off` | everyone | one tap |
| `POST /bills/:id/print` | `payments.collect` | also while read-only |
| `POST /bills/:id/split` | `payments.collect` | by person or by item |

## Screens

`ui/BillsScreen.tsx` is the list, one bill, and each step on it, by address. `ui/TaxScreen.tsx` is for the
owner and managers. Bills are made on a device of the restaurant; the owner's own browser can read, void
and refund.

- **A credit note** is a page of its own under its bill, and `ui/UsedScreen.tsx` has the numbers of a month
  for the owner and managers, with a CSV file. A refund can be for some items: `ui/refund.ts`
- **Print or save as PDF** opens the browser's own print window with only the bill or the note on it, also
  without internet. It does not use Printing
- **Offers come through a slot.** A new bill has the slot `billing.offers`, where Rewards shows what fits. What
  staff choose becomes the bill's discount, without a PIN, and the server asks Rewards to confirm it
  (`rewards.useOffer`) while it saves the bill. If the bill changes, the offer comes off and the page says
  so. A bill with an offer is never saved on the device
- **Open orders come through slots.** The bills screen has the slot `billing.to-bill`. Orders fills it, and
  has the slot `orders.to-bill` around its orders there, on an order and on a table. Billing fills that one
  with the buttons and links. The context is `look` and `parties`, a list of `PartyToBill` as JSON
- **The device works out what is shown** with `calc.ts`, the same way with and without internet, and the
  server checks the total. The number is taken on the device before the bill is sent, and a bill without an
  answer is saved on the device under the same id and number
- **Nothing is billed twice.** `ui/kept.ts` keeps the bills that the server's last answers had and which
  lines are billed, order by order, with the time. `billedLines` in `ui/shown.ts` puts that together with
  what this device saved. It is read again right before a number is taken, also for what another tab did.
  After a change, `openInstead` puts the bill in the place of the page that made it
- One bill is for up to 20 orders of a party. With more, the screen says how many are left
- If the total changed, the page says so and keeps the discount and the charge. A charge counts only for the
  percentage the guest agreed to: at another one it comes off, and staff ask again
- A manager's yes for a discount is for that bill and that amount. If the bill changes, it is asked again
- `ui/shown.ts` puts what this device saved on top of what the server gave. `ui/data.ts` keeps today's
  bills, the billed lines, the numbers and the tax settings for when the internet goes

## On paper

`api/print.ts` gives each bill to Printing (D07), if it is on, in the transaction that saves the bill. The
bill is saved whatever it answers. `slip` in the answer of `POST /bills` and `POST /bills/:id/print` is
null without Printing, or `{ state, copy, losesText }`. `not_asked`: it did not work. With `losesText` the
printer cannot write all of it, such as a dish in Hindi: the paper says so, and the screen must too.

- The slip is named `thingId` the bill, `partId` null. After the service charge came off or the bill was
  voided it is another slip, `partId` the id of that change. A device without internet uses the same names
- A slip with the old words that has not come out is withdrawn. After a service charge came off, the new
  one takes its place. A void prints only when somebody asks
- `POST /bills/:id/print`: the bill if it never came out. If it did, or may have because the printer
  did not answer, a copy that says so. A bill older than
  14 days is always a copy, because Printing forgets after 15
- A bill that is void from the start does not print by itself

## Numbers of a month

A gap belongs to the month of the bill after it. The reason is `waiting` (a manager has to decide about a
bill made without internet), `dismissed`, or `not_used`: a device took the number, and no bill arrived.
`apart` has waiting and dismissed bills of the month that are in no gap there. With `wasRestored` a missing
bill may also be one that the server lost.

## Other docks

`readGuestBills` gives a guest's phone the bills with its orders, without the buyer or any name of staff.

`billingCalls` in the schemas: `readBill`, `readBills` for up to 50, and `listOrderBills` for the bills that count with a line of an
order. A bill says what it comes to now, whether it is void, and which bills it replaces, so that something
done once for each bill is not done again for a corrected one. It never says who the guest was.

The events are `billing.bill.issued` and `billing.bill.changed` (void, refund, service charge taken off),
sent in the transaction of the change. A bill made without internet is told when it arrives, and one that
was billed twice never. On a bill that counts, the page has the slot `billing.bill` with its `billId`.
- `readTaxPapers` gives Accounts what the files for an accountant are made from: bills and credit notes with a GSTIN one by one, the others added up by day, and which numbers were used

## Without internet

`offline-bodies.ts` and `calc.ts` run on both sides, so the device works out the same amounts. Records:
`billing.bill.issue`, `billing.bill.split`, `billing.charge.off`. Voids, refunds and corrections need the
internet. The guest already holds the paper, so a bill is saved exactly as printed or waits:

- Nobody can accept: `amount_wrong`, `number_taken`, `practice_order`, `tax_type_mismatch`, `id_used`,
  `no_numbers_left`, `wrong_time`, and rules or details that differ from the server's (`tax_differs`,
  `details_differ`)
- A manager can accept: `already_billed` (kept with its number, but void from the start), `wrong_series`,
  `wrong_year`, and, only after a restore, copies the server lost (`tax_unknown`, `details_unknown`).
  Without a restore nobody can accept those: the device made them up
- Saved, for staff to look at: `already_billed` once accepted, for whatever reason, `order_changed`, `order_missing`, `old_tax_rules`

An accepted `already_billed` bill is void as a whole. If it had something that was on no other bill, that
can be billed again.

## Not here yet

- A credit note on a thermal printer: Printing knows bills and kitchen slips only
- A reminder that a note lowers the tax only until 30 November after the year of the bill, and only if a
  guest with a GSTIN gives back the credit they took
- How a refund was paid back: it comes with Payments
- Legal details that changed while a device had no internet: its bills are saved as printed, with
  nothing to look at
- A line cancelled on the order after it was billed changes nothing on the bill. Staff correct the bill

## The golden trading day

`tests/__golden__/tax-day.json` is what the old app billed, printed and reported on one day. It is never
edited, and a test checks its fingerprint. `tests/golden-day.test.ts` bills the same day through this dock.
