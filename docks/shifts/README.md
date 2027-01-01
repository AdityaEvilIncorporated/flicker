# Shifts and cash (`shifts`)

Dock number 9. Table prefix `dk_shifts_`. How much cash should be in each drawer, how much is there, and
who has the rest.

Works alone: then whoever closes types the cash sales, or leaves them out and nothing is compared. With
Payments it knows each cash payment. When it is off, closed shifts stay readable.

## Rules

- One drawer is one device with an open shift. Opened with a count and closed with a count. The database
  refuses any later change, apart from one reason for a difference
- Each rupee of cash from guests is in exactly one place: the drawer of the device that took it, a
  handover, or still with the person who took it (their device had no shift open). Taking a payment back
  follows the payment
- A payment that arrives after its shift was closed joins that shift and shows as "after the count". The
  numbers of the count stay
- Blind close: the server does not say what should be in an open drawer, unless the person may see
  reports. Someone who may see the day in Payments can still add it up from there
- Cash in the safe, and more paid out than the limit in the settings (₹500 at first), need `cash.adjust`:
  a manager alone, anyone else with a manager's PIN for exactly that sum. So does taking back a mistake
- A handover names the sum on the screen. If it is old, nothing is saved (`held_changed`). A different
  count needs a reason
- Bills not paid, cash with staff and silent devices are shown before closing. They stop nobody
- Counting begins with the first shift, and again after seven days without one. Cash from before is not
  held against anybody

- Cash for alcohol is in the same drawer. Bar keeps it apart from Payments, so each is read up to a mark of
  its own. A void bar bill that was paid in cash leaves the drawer of whoever gives the money back
- With only one of Payments and Bar on, the cash sales are not typed: cash that the other would know has to go
  in with "Cash in or out"
- Event totals add up Payments only. Bar money is not in them

## Without internet

Opening, cash in or out, and closing are saved on the device with the id they have on the server, so they
count once. The difference shows when they have arrived: `cash_differs` and `shift_closed` are for staff to
look at. Handovers, taking back and events need the server.

## Addresses, under `/api/docks/shifts`

| Address | Right | |
|---|---|---|
| `GET /now` | `shifts.manage` | the drawer of this device, who holds cash, other open drawers |
| `POST /shifts` | `shifts.manage`, on a device | `openingPaise` |
| `POST /shifts/:id/moves` | `shifts.manage` | `kind` (`paid`, `added`, `safe`), `amountPaise`, `reason`, `approvalId` |
| `POST /shifts/:id/handovers` | `shifts.manage` | `staffId`, `heldPaise`, `countedPaise`, `reason` |
| `POST /moves/:id/undo`, `POST /handovers/:id/undo` | `shifts.manage` and a yes | `approvalId` |
| `GET /shifts/:id/checks` | `shifts.manage` | what is still open |
| `POST /shifts/:id/close` | `shifts.manage` | `countedPaise`, `salesPaise` |
| `POST /shifts/:id/reason` | `shifts.manage` | `reason`, once |
| `GET /shifts`, `GET /shifts/:id` | `shifts.manage` | `show=unexplained`, `after`, `limit` |
| `GET /mine` | `payments.collect` | the cash on the person who asks |
| `GET /events`, `GET /events/:id`, `POST /events`, `POST /events/:id/remove` | `reports.view` | sums of a span of time |

## For other docks

`shifts.records` (`packages/schemas/src/docks/shifts.ts`): `listClosedShifts` and `listPettyCash`.
