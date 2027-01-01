# Delivery (`delivery`)

Dock number 19. Table prefix `dk_delivery_`. Orders that leave the restaurant: packed, sent, paid for, and checked against what an app pays out.

Works alone: orders are typed in. With Orders, every delivery order taken there is in the log by itself. There are no links to the apps, since those need the partners' approval.

## Rules

- A delivery that comes from Orders has the id of its order, so it cannot be there twice. A typed one has the app's name and order number, and the same number of the same app is refused, whatever the capitals, spaces or `#`
- The stage follows from the steps, which are only ever added (`rules.ts`). A wrong tap is not erased: a `reopened` step puts the delivery back on its way, and its cash does not count
- **What to collect is what the bill comes to**, with its tax and discount, once Billing has made one for this order alone. Dishes that are on no bill yet, before the bill or added after it, count at the order's prices. These have no added tax in them, and the page says so. What somebody typed wins over both
- Packing needs a tick for every line. A cancelled line in Orders leaves the list
- **A rider is any active staff member who may carry** (`deliveries.carry`: waiter, cashier, managers). There is no role of its own
- "My runs" shows what was given to the person who is signed in, with address and number, until the run ends. What they ended stays for the day without name, address or number. Giving a run is in the activity log, so the owner sees who got a customer's number
- An app's own rider is a delivery without a rider. Nobody then waits for its end, and it brings no cash
- **Cash counts once.** What a rider took belongs to one hand-over. A difference needs a reason. After the hand-over the delivery cannot be reopened. A cashier cannot take in the cash they carried themselves; a manager can
- Delivery marks nothing paid in Orders, Billing or Payments. After the hand-over, staff take the payment on the bill as always
- A delivery from Orders is cancelled in Orders. Only one that came back can be cancelled here
- A payout is compared by order number. Missing, extra and different are shown, and nothing is corrected. A cancelled order counts as 0. Removing a payout hides it
- The columns of a payout file are guessed from its headings, and a person can choose others. It was never tried with a real app's file
- With several outlets, each has its own deliveries, hand-overs and payouts

## Customers

Name and number stay with the base customers and are never copied here. An address is kept only with a customer, and deleting the customer empties it, also after a restore. Reasons are fixed choices, so that nobody types personal data into them.

## Without internet

An app's order can be added and a rider can end a run. Both arrive once, as of the time they were made. If the counter said something else meanwhile, the record waits for a manager. The rest needs the server.

## Addresses, under `/api/docks/delivery`

| Address | Right | |
|---|---|---|
| `GET /open`, `GET /deliveries/:id`, `POST /lines/:id/tick`, `POST /deliveries/:id/packed` | `deliveries.pack` | what is going on, and packing. A cook gets no price, name or address |
| `GET /deliveries`, `GET /choices`, `POST /deliveries`, `/deliveries/:id`, `/deliveries/:id/steps` | `deliveries.manage` | the log, and every other step |
| `GET /cash`, `POST /handovers` | `deliveries.manage` | the cash riders have |
| `GET /runs`, `POST /runs/end` | `deliveries.carry` | the rider's own runs |
| `/payouts` | `reports.view` | what an app paid |

## When it is off

Read-only, what was taken still goes out and its cash still comes in, and nothing new is added. While it is off it hears nothing from Orders.
