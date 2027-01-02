# Payments (`payments`)

Dock number 4. Table prefix `dk_payments_`. What guests paid for their bills: cash, UPI and card, taken
by staff. What restaurants pay for this product is somewhere else (`apps/api/src/pay`).

Needs Billing, because money is taken on a bill. With Orders, the orders on a bill are marked as paid
once it is, and Orders' own "Mark as paid" is gone from the screens. When it is off nothing can be
taken, and what was paid stays readable.

## Rules

- A payment, a payment taken back and money given back are rows of their own. The database refuses to
  change or delete them, for the owner of the tables too
- Together never more than what is to pay. The screen sends the sum it shows, and if that is old, nothing
  is saved (`due_changed`)
- Payments belong to the bill and to the bills that replace it: after a correction the money counts on
  the new one. A refund, a void or a charge taken off can leave money to give back
- Taking a payment back needs `payments.reverse`: a manager alone, anyone else with a manager's PIN for
  exactly that payment. What was given back to the guest cannot be taken back again
- Once a bill is not paid any more, its orders are not either, so their table is not freed. What staff
  marked in Orders themselves stays. A void bill changes nothing about its orders
- Nothing here sees a bank account. For UPI the screen shows a code with the exact sum, and staff say that
  the money came. Of a card only the last four digits are kept, and only if staff type them
- Practice orders have no bill, so no payment
- What a customer pays later is no payment. It is in `dk_payments_accounts`, settles the bill and is in no sum of money. When the bill becomes less it goes down first, and only real money is given back

## Guests pay from the table

With QR ordering on, a guest sees the bills of their own party on their phone, and pays by UPI straight to
the restaurant. No payment company is in between, so nothing here can see the money.

- QR ordering says which orders are the party's (`qr.readTable`), Billing gives the bills with those orders
  (`readGuestBills`). A bill typed without an order, and an order that QR ordering keeps itself, have no
  way to a table, so the guest does not see them
- A guest cannot say that they paid. Going to the UPI app makes a row in `dk_payments_claims`, and the till
  rings at once: "Table 4 is paying Rs 100 by UPI". The row is in no sum and pays nothing. Staff look in
  their own UPI app and record the payment with one tap (`confirm`), by the same rules as any other, or
  say that it did not come. The guest's page says `received` only after that, and no more once the
  payment was taken back
- It holds the amount for 5 minutes, so that two phones do not pay the same. After that the table can pay
  again, and staff still see it until they answer or the guest says that they did not pay
- Is a claim more than what is still to pay, or did staff write down a UPI payment of the same sum since the
  guest began, staff are asked first: it is counted already, or it came as
  well. Then there is money to give back
- Without a UPI ID the guest sees the bill and is asked to pay the waiter

## Without internet

A payment is saved on the device with the id that it has on the server, so it counts once. Money that was
really taken is always kept. What does not fit is for staff to look at: `bill_missing`, `bill_void`,
`paid_more`. Taking back, giving back and the lists need the server.

## Addresses, under `/api/docks/payments`

| Address | Right | |
|---|---|---|
| `POST /payments` | `payments.collect`, on a device | `billId`, `method`, `amountPaise`, `duePaise`, and what else the guest gave |
| `POST /payments/:id/reverse` | `payments.collect` and a yes | `reason`, `approvalId` |
| `POST /bills/:id/returns` | `payments.record` | money given back |
| `GET /bills/:id` | `payments.collect` | one bill: owed, paid, each payment |
| `GET /bills?show=open` or `over` | `payments.record` | not paid, or paid too much |
| `GET /day?day=` | `payments.record` | sums by way of paying and person |
| `GET /payments?day=` | `payments.record` | each payment, newest first, with `after` and `limit` |
| `GET /claims` | `payments.collect` | guests who went to pay and wait for somebody to look |
| `POST /claims/:id/confirm` | `payments.collect`, on a device | the money came. Records the payment. `more`: on top of what was to pay |
| `POST /claims/:id/answer` | `payments.collect` | `not_arrived` or `counted`. Records no money |
| `GET /settings`, `POST /settings` | `payments.collect`, the owner | the UPI ID |

For a guest's phone, under `/api/visits/:visitId/docks/payments`: `GET /table`, `POST /claims` (goes to the
UPI app), `POST /claims/:id/stop`. For a locked till: `GET /waiting` under
`/api/locked/device/payments`, a number only.

## For other docks

- `recordCash` is cash for something that is no bill. It is in `listCash` only, so that Shifts counts it.
  Undone at another outlet, it leaves the drawer of the outlet that counted it.
  A mistake names what it undoes, and then leaves the drawer where that was counted
- `readAccount`, `putOnAccount` and `takeOffAccount` are for docks that know who settles a bill without paying
  now: Accounts (they pay later) and Rewards (they paid ahead)
- `payments.records` (`packages/schemas/src/docks/payments.ts`): `readPaid`, `isTakingPayments`,
  `listUnpaid`, `sumMoves` for any span of time, `sumDays` for reports, and `listCash` for Shifts, which
  keeps account of where the cash is
- The event `payments.bill.paid`
- Billing's bill page has the place `billing.pay`, which this dock fills
