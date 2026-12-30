# Orders (`orders`)

Dock number 2. Table prefix `dk_orders_`. Works alone: staff type the items and prices. When it is off,
no order can be taken or changed, and orders already taken stay readable.

## Asking it from another dock

`ordersCalls` in `packages/schemas/src/docks`: `takeOrder`, `addLines`, `cancelLine`, `listOpenOrders`
and `readOrder`. It sends the seven `orders.order.*` events.

- `takeOrder` takes an order that somebody already accepted, so it never waits for payment
- A draft, or an order that waits for payment, sends no event. When it is accepted, the other docks get
  all of it. `readOrder` finds it earlier
- The order id and the line ids decide what is a repeat. The same id with other lines is `id_used`
- A repeat at a table is a yes wherever the party sits by now
- An event says which order, not what changed. Read the order and compare

## Rules

- Stages: draft, waiting, accepted, preparing, ready, served (table) or collected, cancelled. The
  allowed steps are in `api/rules.ts`. Ready can go back to preparing. Finished is finished
- Lines, cancellations, stage steps and paid marks are only ever added. The database refuses to change
  or delete them
- Cancelling needs a reason, and a manager's approval once the order is accepted. Cancelling the last
  line cancels the order
- Paid is a label that staff set, not a payment. It holds while the marks reach the total, so an added
  line makes a paid order unpaid. There is no undo
- Pay first is for the counter and parcels. The order waits until it is paid, or with the setting
  `kitchenAfterPayment` off, goes to the kitchen at once. Either way it is not handed over unpaid.
  Table and phone orders are paid later
- An order keeps its prices. A held order is not priced again when it is placed
- An order follows its party, not its table. Once they leave, nothing can be added (`table_closed`), and
  what was still open leaves the list with its stage and payment as they were
- While Orders is off it hears no events. A table name may then be old until something is added

## Tokens

A token is a letter and a number, such as `A-12`. Numbers restart each day in India.

- **A shared device gives out its own numbers, also with internet.** It alone knows about orders it has
  not sent yet. `POST /tokens/mine` says its letter and the next number the server knows of. The device
  goes on from the higher of that and its own last number
- A letter belongs to one device for ever. An owner without a shared device, and other docks, get
  numbers from the server, with a letter of its own (normally `W`)
- The columns are `number_day`, `number_letter` and `number`, because the owner's download leaves out
  columns named after tokens

## Staff routes, under `/api/docks/orders`

The bodies are in `api/input.ts`. `orders.take` takes and cancels, `payments.collect` marks as paid,
`kitchen.status` may set preparing and ready, `devices.manage` changes a letter.

- `GET /orders?open=true&after=`, `GET /orders/:id`
- `POST /orders`, `/orders/:id/lines`, `/place`, `/paid`, `/stage`, `/cancel`, `/lines/:lineId/cancel`
- `POST /tokens/mine`, `/tokens/letter`

A refusal is `409 { refusal: { reason, ... } }`, and nothing was saved. Those a screen should expect:

- `total_changed`: `totalPaise` is what the screen showed. The answer has the new prices: show them
- `items_refused`: from Menu, one problem for each line
- `use_the_menu`: with Menu on, only people with `prices.override` type a price
- `token_taken`: go on from `next`. `token_needed`: the device sent none
- `needs_approval`: `orders.cancel_accepted`, for the line's id and its price, or for the order's id and
  its total

## Pre-orders, phones and the pickup screen (T-050)

- A pre-order is a held order with a pickup time. Staff send it to the kitchen; they are reminded half an hour before
- With the setting `takeawayOrdersOnWhatsapp` off, a diner's takeaway order comes here (`POST .../preorders` on a visit). It is held until staff accept it, so nothing reaches the kitchen from outside. Menu keeps `takeawayInApp` beside it, so that a diner's page asks Orders only where this is chosen
- One phone number can leave 3 orders waiting, a restaurant 40. A diner may order up to 7 days ahead
- When our team turns off ordering in the app (T-083), a diner's new takeaway order is refused with `app_off`, and the public `/place` says `app: false`, so the menu page offers WhatsApp or the counter. The same order sent again still gets its answer. Staff go on taking, accepting and finishing orders
- An order's status page is `<order app>/#/d/orders/view/<restaurant code>/<order code>`. Both codes are needed, the order's has 80 random bits, and the page shows no name or number. It stops a day after the order is finished
- The pickup screen is `<order app>/#/d/orders/pickup/<restaurant code>`: today's token numbers only, with no sign-in
- The restaurant code is the one on its printed menu. Replacing it ends both addresses: make them again
- Phones that look are remembered in `dk_orders_watchers` for a day, so that only they are told of changes
- Not built: advance money (waits for Payments)

## Practice orders (T-065)

`POST /orders` with `practice: true` goes the whole way, and the kitchen gets it marked. It has no token,
table, phone, held state or offline record, and no status link. The database never lets the mark change.
`orderView` has `practice`: **every dock that counts orders, money or stock must leave these out.**

## Without internet

`ordersSyncKinds` has `orders.order.add`, `add_lines`, `mark_paid` and `set_stage`. The bodies are in
`offline-bodies.ts`, which the screens share. Menu is not asked while such a record is saved (T-051), so
the lines keep the price the device worked out. Tables is.

- A party that the device seated itself is seated when its order arrives. If others sit there by then,
  the order joins theirs and is shown for review (`table_taken`)
- When the server does not answer a new order, the device saves the same order under the same id and
  token. `toSavedLine` in the screens therefore has to match Menu's `priceLine`

- What no longer fits is held for a manager, such as `table_closed` or `wrong_step`. Lines that a manager
  accepts after the party left put the order back on the open list, because they are unpaid
- Saved, and shown for review: `table_taken`, `token_twice`, `paid_twice`, `paid_cancelled`, `other_amount`. Money that
  was taken is always kept
- `ui/staff/unsent.ts` lays what the device saved over the server's list. `ui/records.ts` shows the
  records in the list of saved ones and passes them on by QR
- `forKitchen` in `ui/records.ts` says what the records mean for the cook, whose board shows them
- Holding, sending a held order, cancelling and the customer list need the internet (T-051)

Run the tests with `node tools/dock-matrix-test/run.mjs orders`.
