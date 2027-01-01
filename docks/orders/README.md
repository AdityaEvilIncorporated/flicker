# Orders (`orders`)

Dock number 2. Table prefix `dk_orders_`. Works alone: staff type the items and prices. When it is off,
no order can be taken or changed, and orders already taken stay readable.

## Asking it from another dock

`ordersCalls` in `packages/schemas/src/docks`: `takeOrder`, `addLines`, `cancelLine`, `listOpenOrders`,
`listSittingOrders`, `readOrder` and `isTakingOrders`. It sends the seven `orders.order.*` events.

- `takeOrder` takes an order that somebody already accepted, so it never waits for payment
- A draft, or an order that waits for payment, sends no event. When it is accepted, the other docks get
  all of it. `readOrder` finds it earlier
- `readOrder` says which lines came together (`added`: the id of the order or of the change, and whether
  it was made without internet) and the outlet of the device that took the order. Kitchen names its slips so
- The order id and the line ids decide what is a repeat. The same id with other lines is `id_used`
- A repeat at a table is a yes wherever the party sits by now
- An event says which order, not what changed. Read the order and compare

## Rules

- Stages: draft, waiting, accepted, preparing, ready, served (table) or collected, cancelled. The
  allowed steps are in `api/rules.ts`. Ready can go back to preparing. Finished is finished,
  but for one thing: when the kitchen says that something was not served after all (`kitchen.order.recalled`),
  an order that is still open goes on. Whoever tapped last is right, by the time of the tap
- Lines, cancellations, stage steps and paid marks are only ever added. The database refuses to change
  or delete them
- Cancelling needs a reason, and a manager's approval once the order is accepted. Cancelling the last
  line cancels the order
- Paid is a label that staff set, not a payment. It holds while the marks reach the total, so an added
  line makes a paid order unpaid. Staff cannot undo it. Payments does for its own marks (`undoPaid`), when
  a payment is taken back
- Pay first is for the counter and parcels. The order waits until it is paid, or with the setting
  `kitchenAfterPayment` off, goes to the kitchen at once. Either way it is not handed over unpaid.
  Table and phone orders are paid later
- An order keeps its prices. A held order is not priced again when it is placed
- An order follows its party, not its table. Once they leave, nothing can be added (`table_closed`), and
  what was still open leaves the list with its stage and payment as they were
- While Orders is off it hears no events. A table name may then be old until something is added

## Orders that came by QR (T-086)

- Dishes that staff add to one wait for the guests' yes, or for "Confirmed at table". Until then they are not on the order, its total or in the kitchen. The answer to the request
  is the order as it is, and `guests.waiting` has the dishes
- This dock asks QR ordering whose order it is (`readQuestions`) and stores nothing about it. With QR
  ordering off, or for any other order, a dish goes on at once
- Known by its line ids: a copy that comes later, from any device, asks nothing again, also after a no
- The buttons on the order's page answer at the address of QR ordering, which decides who may, as its own
  page does. They need internet, and are not there for what is still only on the device
- A paid order takes no more (`order_paid`): take a new order for the table. Its page says so in place of
  "Add items". What was added without internet is held, and if a manager accepts it, it goes on without
  asking and the rest is due
- Without internet the record says `guestsDecide`, so that a cook who gets it by QR makes nothing. The
  server finds out by itself. If the party left first, a manager decides, as for any order
- A **new** order that staff take for the same table does not wait: only additions to the guests' order do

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
- `POST /orders/paid`: several orders in one go, for a table that settles. All are marked or none. Each order
  has a `markId` made by the screen: sent again with the same one, after a lost answer, it counts once
- `POST /tokens/mine`, `/tokens/letter`

A paid mark may carry a `method`: `cash`, `upi` or `card`. It is what staff say, and nothing is charged.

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
- A phone that got no answer sends the ids of those tries as `replaces` when it tries again with something changed. Only one of them is ever saved, whichever arrives first. If an earlier one is here, the answer is `already_here` with its status code, unless the restaurant turned it down
- One phone number can leave 3 orders waiting, a restaurant 40. A diner may order up to 7 days ahead
- When our team turns off ordering in the app (T-083), a diner's new takeaway order is refused with `app_off`, and the public `/place` says `app: false`, so the menu page offers WhatsApp or the counter. The same order sent again still gets its answer. Staff go on taking, accepting and finishing orders
- An order's status page is `<order app>/#/d/orders/view/<restaurant code>/<order code>`. Both codes are needed, the order's has 80 random bits, and the page shows no name or number. It stops a day after the order is finished
- The pickup screen is `<order app>/#/d/orders/pickup/<restaurant code>`: today's token numbers only, with no sign-in
- The restaurant code is the one on its printed menu. Replacing it ends both addresses: make them again
- Phones that look are remembered in `dk_orders_watchers` for a day, so that only they are told of changes
- Not built: advance money (waits for Payments)

## Practice orders (T-065, T-087)

`POST /orders` with `practice: true` goes the whole way, and the kitchen gets it marked. It has no token,
table, phone, held state or offline record, and no status link. The database never lets the mark change.
An order at one of Tables' practice tables is always practice too, whatever was asked, also from QR
ordering and from a device without internet. A QR order at another place says it itself (`takeOrder`).
A record made offline says so too (`practice`), and that counts only when Tables no longer knows the
party: the practice tables were put away, or Tables was switched off or is not approved.
`orderView` has `practice`: **every dock that counts orders, money or stock must leave these out.**

## Without internet

`ordersSyncKinds` has `orders.order.add`, `add_lines`, `mark_paid`, `set_stage` and `cancel`. The bodies
are in `offline-bodies.ts`, which the screens share. Tables is asked where the party is, and Menu about
the prices.

- A party that the device seated itself is seated when its order arrives. If others sit there by then,
  the order joins theirs and is shown for review (`table_taken`)
- When the server does not answer a new order, the device saves the same order under the same id and
  token. `toSavedLine` in the screens therefore has to match Menu's `priceLine`. Names are not compared:
  an item may be renamed in between
- **Prices** are the same rules as with internet. With Menu on, a line typed by hand needs somebody who
  may give a price, or their PIN: otherwise it is held (`approval_missing`). An item keeps the price that
  the guest was told. If Menu has another one now, or it was sold out, the order is saved and shown for
  review (`price_changed`, `price_unchecked`, `sold_out`). `picked` carries the size and extras by id,
  because a line has only their names: whoever makes such a record has to fill it, or it cannot be checked
- **Cancelling** names the lines that were on the screen, so what others added since stays
  (`cancelled_partly`). Whether it needs a manager depends on how far the order is when the record
  arrives. The amount has to be right, because it is what the manager saw. `what` is only for people
- What no longer fits is held for a manager, such as `table_closed` or `wrong_step`. An order or lines that
  a manager accepts after the party left are marked `stays_open`: Tables freeing the table does not close
  them, so they stay on the open list until paid or cancelled
- Saved, and shown for review: also `token_twice`, `paid_twice`, `paid_cancelled`, `other_amount`. Money
  that was taken is always kept
- `ui/staff/unsent.ts` lays what the device saved over the server's list. `ui/records.ts` shows the
  records in the list of saved ones and passes them on by QR. Whoever takes them in enters a manager's
  PIN for a typed price, a cancel or money
- `forKitchen` in `ui/records.ts` says what the records mean for the cook, whose board shows them
- Holding, sending a held order and the customer list need the internet

Run the tests with `node tools/dock-matrix-test/run.mjs orders`.
