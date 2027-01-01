# Accounts (`accounts`)

Dock number 11. Table prefix `dk_accounts_`. Roughly what a month earned, what was spent, who owes money, and files for the accountant.

Works alone: expenses and what customers owe are typed in. Sales and the GST file need Billing. Petty cash comes from Shifts and purchases from Stock.

## Rules

- Everything is in whole paise. Records are only ever added. A wrong one is taken back with a reason and stays on the list
- **The month is always an estimate.** Bills without their tax, less what was given back without its tax, less what was spent. Tax is never income. What was given back counts in the month it was given back. Tax that a composition restaurant pays itself is not taken off
- **Petty cash and purchases are read from Shifts and Stock each time and never copied**, so each counts once, and is gone here when it is taken back there
- **Bar money is not in the month and not in the files.** It is outside GST and in no bill of Billing; "State tax of a month" in Bar bills has it
- A day of an expense is not in the future and at most 800 days old
- Photos of receipts are JPEGs of at most 60 KB, 50 MB for a restaurant. One that no expense uses is deleted after a day. The browser never keeps one
- What a customer owes is the sum of their entries. There is no sum anywhere else
- **On an account is not a payment.** Payments keeps its own list of it (`putOnAccount`), so the bill is settled and no drawer or report counts money that nobody gave
- Whoever takes payments may put a bill on an account, up to the customer's limit. Above it a manager allows that one entry with a PIN. All the rest is for owners and managers
- Changes of accounts take turns, so that two tills cannot pass a limit together
- When a bill becomes less, the account goes down before any money is given back. If the customer paid since, the account goes below zero
- **Cash that a customer pays on their account is in the drawer.** Accounts tells Payments (`recordCash`), and Shifts counts it at the device where it was typed. It is no payment and in no report of sales. Taken back, it leaves the drawer where it was counted. Without Payments or Shifts nobody counts it
- A customer pays at most what they owe. Money in advance would need rules of its own
- With several outlets, expenses and money taken from the drawer belong to one. What customers owe is one sum for all of them, and the accountant's files cover the whole restaurant
- Deleting a customer empties the notes on their account. What they owe stays, without a name

## While it is off

Nothing can be added and all stays readable. News of a bill that changes meanwhile is not kept: a manager takes that bill off the account by hand. If it is read-only because it was not paid for, customers can still pay what they owe and mistakes can be taken back.

## Files for the accountant

Flicker files no returns, and the page says that an accountant has to check the files.

- **GSTR-1** (`api/gstr1.ts`): JSON for a month. Nobody publishes the exact format, so it follows descriptions of what the portal's offline tool writes. **It was never uploaded to the portal.** Everything is inside the state. Bills with a GSTIN are listed one by one. Credit notes for everybody else make their sums smaller. Liquor is outside GST. Only what was sold under regular GST is in it, and a month without any has no file. In a month with both schemes the table of used numbers still counts all, and the page says so. Unused bill numbers count as cancelled
- **Tally** (`api/tally.ts`): two XML files, ledgers and then vouchers. Bills with a GSTIN have a voucher each, all others one a day. Every voucher adds up to zero, or no file is made. Its id stays the same, so a second import should change it and not add it again. **It was never imported into a real Tally.** Left out: purchases from Stock, and what customers owe or paid later

## Addresses, under `/api/docks/accounts`

`payments.record` is enough for the first three, `accounts.manage` is needed for the rest.

| Address | |
|---|---|
| `GET /room` | who may pay later, and how much more fits |
| `GET /bills/:id`, `POST /bills/:id/charge` | whose account a bill is on, and putting it on one |
| `POST /bills/:id/take-off` | the bill is to pay again |
| `GET /month?month=` | the estimate |
| `GET /expenses?month=`, `POST /expenses`, `/expenses/:id/take-back` | what was spent |
| `POST /photos`, `GET /photos/:id` | receipts |
| `GET /customers`, `GET /customers/:id`, `POST /customers/:id` | who pays later, one account, its limit |
| `POST /customers/:id/owed`, `/customers/:id/paid`, `/entries/:id/take-back` | sums typed by hand |
| `GET /files?month=`, `POST /files/gst`, `/files/tally` | for the accountant |
