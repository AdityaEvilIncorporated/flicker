# QR Ordering (`qr`)

Dock number 8. Table prefix: `dk_qr_`. Requires `menu` (D-013); optionally uses `tables` and `orders`.

## Behaviour

- **When the menu changes:** Menu's events tell every open phone of the restaurant to load the menu again (`menu-notice.ts`), at most once in 10 seconds: an upload changes hundreds of items one after another, and a phone may ask 120 times a minute. With something in the cart it then asks what that costs now.
- **With Menu:** reads the dine-in menu and computes all prices on the server when an order is sent and again when staff accept. Diners never send prices (`chosenItem` strict schema).
- **With Tables on:** tables come from Tables. Rooms and outdoor spots are kept in `dk_qr_places`, and so
  is an own table whose party is still there. Tables says which party a phone belongs to, also after it
  moved. The four `tables.sitting.*` events (started, moved, merged, ended) keep orders and carts right
- **With Tables off:** table, room and outdoor places are all kept in `dk_qr_places`, and freeing a place ends its sitting, closes its cart, rejects waiting orders, calls `endVisits`, and sends `qr.sitting.ended`.
- **With Orders on:** accepted orders are sent via `ordersCalls.takeOrder`.
- **With Orders off:** accepted orders are kept in `dk_qr_orders` (`storage = 'kept'`), sent to the kitchen when it is on, and listed by both staff routes and `qrCalls.listOpen`.
- **Switched off:** writes return `403`, public pages return `403`; past orders, history and `qrCalls.listOpen` remain readable.

## Diners' screens

`ui/diner/`, opened by a printed code at `<order app>/#/d/qr/view/<code>`. A phone opens a visit when
the page opens, because the cart is shared, and keeps one live connection. After a change to a cart or
an order, `api/phones.ts` tells the other phones of that table or party to look again. Orders and the
kitchen moving an order on reaches them the same way, through their events.

## Orders sent before anyone is seated

They have no sitting, and a diner cannot open one. `attachUnseated` gives them their party's sitting when
a waiter seats, moves or merges it, and accepting asks Tables again, so a late event does no harm. Both ask
by the phone that sent the order, never by the table alone: other guests may sit there by now. If that
phone's visit has ended, accepting is refused as `table_closed`, and other phones neither see the order
nor have it counted against their limit. Dishes in a cart follow the phone that added them.

## Changes after an order is sent (`api/changes`)

A diner agrees to everything on their order.

- Staff ask for a change (`edit` a waiting order, `add` to an accepted one). It waits in
  `dk_qr_order_changes` and is not on the order, nor in the kitchen, until someone at the table says OK.
  While it waits, the order cannot be accepted. One waits at a time for each order.
- "Confirmed at table" says OK for guests who said it aloud. It is labelled on both screens, kept with the
  name of who tapped, and counted by `GET /changes/summary`. A new price at accepting works the same way.
- After an OK, staff still accept the order. The first answer counts: a late one gets
  `already_decided` with what was decided.
- "I didn't order this" opens a dispute and a call for help with ordering. It never takes a line off.
- An order that is served, cancelled or paid, here or in Orders, takes no more. A question about it that
  still waits is closed.
- Dishes that staff add in Orders to one of these orders wait in the same way (`api/changes/asked.ts`).
  Orders asks with `qrCalls.askGuests`, and shows what waits from `readQuestions`. A yes gives the lines
  back to Orders as they were: with their course, a typed price, and the price that the guests saw. Only
  a dish that is sold out by then is refused. Several may wait, because a device can bring several that
  were added without internet: they are queued, and the phone is asked one after another.

## Without internet

- The cart changes on the phone alone (`ui/diner/offline-cart.ts`) and is sent when there is internet
  again. It can also be shown as a code, which holds ids and counts, never names or prices.
- If somebody ordered a dish before such a change arrived, the phone says so. The order stays as it is.
- A waiter's device reads it at `#/records/scan` with the menu and codes that it kept from `GET /scan`
  (`ui/records.ts`), shows today's prices, and saves `qr.order.scanned` (`offline-bodies.ts`).
- On the server (`api/offline.ts`) it becomes a waiting order, priced again, that staff still accept. Every
  dish keeps its line id, so a dish that was sent before, from the phone or from another scan, is left out.
- Held for a manager: the table was freed, the code replaced, a dish sold out or gone, Menu off.
- A waiter needs the internet once in a while: the kept menu is asked for again after 2 hours. A page that
  was never loaded cannot open.

## When our team turns off ordering in the app

Not the restaurant's own pause: a superadmin does it, for one restaurant or all (T-083).

- `POST /cart/send` refuses with `ordering_off`. The same send again still answers with the order it made.
  The cart can be changed and shown to a waiter, calls work, and orders already sent go on
- The phone says so (`ui/diner/OffNote.tsx`) and offers WhatsApp if Menu has a number and takes table
  orders there, also where the app was chosen. Never while an order of that table is under way. Pressing it
  asks the server again and empties the cart first, so the same dishes cannot be sent here later
- Whatever is on an order already is never held or refused: a code scanned twice, or a cart sent from two phones, ends in the order that exists
- A scanned order made after that moment is held for a manager as `qr_ordering_off`, and can be accepted once
  ordering is on again. One made before goes on
- Known gap: someone who opens the WhatsApp page by another way, such as the menu's own table code, can still
  order there while an order from the app is under way

## Practice orders (T-087)

The owner's setup list and Tables open `places/practice`: a code to scan, and the order that comes back.

- With Tables on, the code is for a practice table. With it off, QR ordering has one place of its own,
  `Practice`, which cannot be renamed and is not on the sheet of codes
- An order is practice because its place is. The phone never says so, and the database holds the mark
- It goes the whole way: Orders and Kitchen get it marked, it uses no token, and the phone and staff both
  see that it is practice. `GET /changes/summary` leaves it out, and its history is logged as `qr.practice_*`
- There is none while our team has turned off ordering in the app, or where table orders go to WhatsApp

## A table freed late

A device without internet may say long after that a table was freed. Phones that scanned it since are the
next guests (`api/next-guests.ts`): their visit, dishes, call and waiting orders leave the party that had
already gone, and wait like those of guests nobody has seated. If others were seated there since, all of
it goes to them, whichever message comes first.

## Waiter calls

- Reasons: water, order help, bill, clean, other. One open call per reason for a party, or for a table
  nobody seated yet.
- The last handler hears first (Tables says who), after 30 s all waiters, after 2 min also the manager.
  Without a last handler all waiters hear at once. `GET /calls` answers `ringsForMe` for whoever asks.
- "I've got it" stops the alerts, and the first tap wins. A sign-in by email has no name to put on a
  call, so it can only mark one done. A taken call that was never marked done stops blocking a new one
  after 2 minutes.
- A waiting order is brought up again every 2 minutes, also to the manager.
- `onTick` (run by the server every 5 s) spreads the alerts and tells the screens. Everything is worked
  out from saved times, so a restart loses nothing.
- A call follows its party when it is seated, moved or joined, and ends when the table is freed.
- A table that orders on WhatsApp has "Call waiter" on its menu page (`ui/diner/CallPart.tsx`, in Menu's
  `menu.table` slot). It opens the visit and its live connection only when tapped, to spare requests.
  `GET /place` says `calls`: false for the menu's own code, and while the dock is read-only.
- Pausing stops new orders from being sent; calls still work. The waiting time shown to diners is the
  number of minutes staff set.
- A screen of the app that locked itself goes on ringing and says how many orders and calls wait, from
  `GET /api/locked/device/qr/waiting`: two numbers and nothing else. A locked kitchen board does not.
- A closed tab or a phone that is asleep does not ring: there are no push messages. **Not tried on a real
  phone.** The alert shows again when the screen is opened.

## Settings (`data.dock_settings`)

- `acceptMode`: `'every_order'` (default) or `'first_order'` (auto-accepts later orders in a sitting that already has an accepted order).
- `approverMode`: `'any_waiter'` (default), `'super_waiters'`, `'reception_or_manager'`, or `'manager_only'`.
- `maxWaitingPerPlace`: integer 1..50 (default `5`).

- `tableOrdersOnWhatsapp`: tables order on WhatsApp (default `false`). Chosen on the public menu page,
  together with Menu's own settings. Without a number in Menu, tables order in the app.

## Tables (migrations `0800`, `0820`, `0830`, `0850`, `0855`)

All fifteen tables carry `tenant_id uuid NOT NULL`, `PRIMARY KEY (tenant_id, id)`, `tenant_id` in every unique key and foreign key, forced RLS via `app.protect`, and no `DELETE` grant for `flicker_app`. `dk_qr_send_requests` and `dk_qr_order_history` are append-only (`SELECT`, `INSERT` only). All tables include `id` and `tenant_id` for automatic inclusion in the owner's CSV export.

## Routes

### Public (`/api/public/:code/docks/qr`)
- `GET /place` — place info for the scanned code (cached 60s, no cookies).

### Diner (`/api/visits/:visitId/docks/qr`)
- `GET /menu` — dine-in menu from Menu.
- `GET /cart` — shared open cart for the visit's place/sitting.
- `POST /cart/items` — add a `chosenItem` (no prices).
- `PATCH /cart/items/:lineId` — update an active cart item.
- `DELETE /cart/items/:lineId` — soft-remove an active cart item.
- `POST /cart/send` — lock cart, enforce waiting limit, compute prices via Menu, create one order idempotently (auto-accepting on subsequent orders when `acceptMode = 'first_order'`).
- `GET /orders` — orders for the current place/sitting.
- `GET /service` — whether orders are paused, and the waiting time in minutes (or null).
- `GET /calls`, `POST /calls` (`id`, `reason`, `note`; the request's record id is the call's),
  `POST /calls/:callId/cancel` (until someone has taken it).
- `POST /orders/:orderId/changes/:changeId/agree`, `/decline` — answer what staff asked.
- `POST /orders/:orderId/disputes` (`id`, `lineId`) — "I didn't order this".
- `POST /orders/:orderId/withdraw` — withdraw while `waiting` (optionally restoring items to the cart with fresh `lineId`s).

### Staff (`/api/docks/qr`)
- `GET /places` — active places (`dk_qr_places` + Tables when on).
- `POST /places` — create room, outdoor spot, or local table (when Tables is off).
- `PATCH /places/:placeId` — rename or update section of a local place.
- `POST /places/:placeId/archive` — archive a local place and retire its code. Refused as `free_first` while this party has unpaid food.
- `POST /places/codes` — get or create printed codes for places.
- `POST /places/:placeId/code/replace` — replace a leaked code and end visits at that place.
- `POST /places/:placeId/free` — free a local place and end all visits there. Unpaid food needs an approval for `tables.close_unpaid`; only an owner signed in by email needs none.
- `GET /orders` — paged orders list (newest first).
- `GET /orders/:orderId` — order details, lines (including cancelled edit lines), and immutable history.
- `GET /orders/:orderId/check-prices` — check a waiting order's prices and availability against Menu.
- `POST /orders/:orderId/changes` (`id`, `kind`, `items`, `note`, `reason`, `confirmedAtTable`) — ask the guests for a change (priced via Menu). `/changes/:changeId/confirm` says they agreed at the table, `/withdraw` takes it back.
- `GET /changes/summary?days=` — how changes were agreed (`reports.view`).
- `POST /orders/:orderId/disputes/:disputeId/close` — sorted out with the guests.
- `POST /practice` (`tableId`, optional) — the practice place and its code, made when there is none.
- `GET /scan` — working codes by place name, and the dine-in menu, for a device to keep.
- `POST /orders/:orderId/accept` — re-price via Menu (a new price needs `agreed`, the prices staff saw, and `confirmedAtTable`), open sitting if needed, send to Orders or keep locally.
- `POST /orders/:orderId/reject` — reject a waiting order with a reason.
- `PATCH /orders/:orderId/stage` — move a kept order through `orderStage`. Cancelling needs `reason`, and an approval for `orders.cancel_accepted`.
- `POST /orders/:orderId/mark-paid` — mark a kept order paid at the counter (label only).
- `GET /calls` — open calls, open disputes, and orders waiting 2 minutes or more.
- `POST /calls/:callId/take`, `POST /calls/:callId/done` — `calls.answer` (waiters, manager, owner).
- `GET /service`, `PUT /service` (`paused`, `waitMinutes`) — cashier, manager or owner to change.
- `GET /super-waiters` — list super waiters.
- `PUT /super-waiters/:staffId` — enable or disable a super waiter.

## Staff screens (`ui/staff`)

- `#/d/qr/orders` (accept, edit, reject, and the orders kept here), `calls`, `places` (with `places/print`,
  the A4 sheet of codes, and `places/practice`) and `settings`. Also a part on the home screen and one on a table's card.
- The app sounds on every page when something new needs the person, and every 30 seconds while it still
  does. The home screen and the list of orders do it themselves, and `Ring` (in `app.always`) elsewhere.
- `GET /orders` and `GET /orders/:orderId` answer `mayDecide`, and `open=kept` lists the kept orders
  still open. `sort=oldest` lists the longest waiting first. An edit may say `expectedRevision`.
- Not built: the look of the diners' menu (theme, photos, logo). Accepting and changing orders needs the internet.

## Contracts and events

- Answers `qrCalls.listOpen` (open calls, all waiting orders and open kept orders).
- `readTable` (only for a guest's phone) says which orders are its party's, and `listPhones` which phones
  show an order. With Payments on, `GET /state` says `paying`, and the guest's page has the place
  `table.pay` for their bill (`view`: `short` on the menu and the cart, `whole` beside the orders).
- `qrEventConsumer` goes to the server beside the dock.
- Not here yet: following the kitchen's progress for kept orders. Staff move their stage by hand. Only when
  the cook takes back a wrong "Served" does a kept order that is served open again, as in Orders.
