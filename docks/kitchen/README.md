# Kitchen (`kitchen`)

Dock number 6. Table prefix `dk_kitchen_`. Alone, staff type tickets. With Orders, accepted orders
come by themselves. When it is off, old tickets can be read and nothing changes.

## Asking it from another dock

`kitchenCalls` in `packages/schemas/src/docks`: `takeTicket`, `cancelLines`, `holdCourse`,
`releaseCourse`, `readItemStates` and `renameOrders`, for a dock that keeps its own orders and whose party
moved. Events: `kitchen.order.items_changed` whenever something about an
order changed, `kitchen.order.ready` when all that is still wanted is ready, and `kitchen.order.recalled`
when a cook takes back what was called served. Only that last one may open an order that is served.

It listens to Orders, so a dock sends a ticket itself only for orders that Orders does not keep. Both at
once is safe: a line is made once. Mount it with `docks: [kitchenDock], eventConsumers: [kitchenConsumer]`.

## Rules

- **A change is its own ticket**, one for each station it concerns, marked `new`, `added`, `cancelled`,
  `held` or `released`. A ticket is never edited into another. A cancelled one stays on the board until
  the cook has seen it (`/tickets/seen`)
- **Cancelled is final.** A line cancelled before its ticket came is not made when it does come
- **An event only says that an order changed.** The order is read as it is now, so late, repeated and
  swapped events end the same. If Orders does not answer, the event is tried again
- An order that Orders calls served or collected leaves the board. Lines the kitchen never got are then
  not made any more. What a cook takes back after somebody handed it over (`handedOverAt`) stays on the
  board, however late or often that news comes. Handing it over again clears it
- Taken back once it is paid and closed, the dish is made and the order stays closed. The cook is told
  (`orderClosed`, and `order_closed` for a tap from offline). For an order that QR ordering keeps, it is not
- A combo is one item for each part, at that part's own station. For other docks the line is as far as
  its slowest part
- Station: the one chosen for the item, else for its category, else the main one. The main station is
  there from the start and has the restaurant's own id. It can be renamed, not removed
- Each station hears by screen, slip or voice, in any mix, at least one. That is decided when a ticket
  is made. Later changes to a station count for later tickets
- Late: `startAt`, the station's target and any extra time have passed and it is not ready. A held item
  has no `startAt` until its course is released
- The parts of one message share `batchId` and `number`. Numbers start at 1 each day in India
- A practice ticket has number 0 and uses up none. It is marked on every list, also on a locked screen.
  With Orders off, the owner's setup list sends one from `board/practice`

## Screens (`ui/`)

`board` (with `done`, `new` and `order/<id>` under it), `tell` and `stations`, and a `home.needs` part
for what has not been said aloud.

New tickets sound on every page of the app for the kitchen role, and for anyone on a kitchen screen
(`Ring.tsx`).

## A kitchen screen that locks

An owner or manager marks a device in Settings, Devices. Locked, it goes on showing `BoardView` and
sounding, through `GET /api/locked/docks/kitchen/board`. That is the only address of this dock it can
read, and `readLockedBoard` names each field it gets: anyone near it can read them, so add none about a
customer, a price or another dock. A tap that changes something asks for a PIN, and the board does it
once that person is signed in, with their own rights.

What staff type as a ticket's title, and notes for the cook, are shown as they are.

## Without internet

The board keeps the last tickets on the device, for whoever signs in there, and says how old they are.
New orders do not arrive by themselves: the cook scans them from the waiter's phone, and passes "Ready"
back the same way. `ui/staff/unsent.ts` lays all this over the server's last answer. An order that came by
QR is a ticket "Not sent yet" until the server's own takes its place, and sounds once.

What an order means for the cook, the dock that made it says: `forKitchen` in its `ui/records.ts` (see
`packages/dock-sdk/SCREENS.md`). Kitchen's own five kinds are in `offline-bodies.ts`, and
`api/offline.ts` takes them under the same id and rules as the routes. Pass `kitchenSyncKinds` to the server
beside the dock. They name items by line and part, because an order by QR has no ids of the kitchen yet.

| It arrives and | Then |
|---|---|
| The kitchen has not heard of the order yet, but Orders has it | It is taken from Orders first, also if it waits for payment |
| The order was served, collected or cancelled before the kitchen ever got it | Saved, nothing changes, and it does not come back on the board |
| Nobody has the order | Held, `missing_record`. Accept it once the order is there |
| The item is further by now | Saved, nothing changes: cooking never goes back by a late tap |
| It is a step back, and the item is not where the cook saw it | Held. A manager can accept |
| The item was cancelled, and the cook made it | Saved, for someone to look at |
| "Served" is taken back, and somebody handed the order over after that tap | Held, `moved_by_someone` |
| Its station was removed | A typed ticket is made at the main station. Putting back what was served is held |

A counter order may still have to be paid, and the kitchen does not know the setting for that. On the
phone that took it, it is not on the board until it is paid or the cook works on it. Passed on by QR, it is
shown with a word about it. Once the server has it, the rule of Orders counts: unpaid and untouched, it
leaves the board until it is paid.

More time, problems, sold out, holding a course, cancelling, "Seen", Done and the stations need the
internet.

## Slips on paper

`api/print.ts` gives each new slip to Printing (D07) in the transaction that makes the ticket: new, added,
cancelled, held and released. The order goes on whatever it answers.

- **Its name**: lines that were added together are one slip, `thingId` the order or change that added them
  and `partId` the station. A device without internet names the same, so an order that arrives twice, late
  or merged with another prints once. Cancelled, held and released slips have the ticket's own id
- The printer is that of the outlet where the order was taken
- **Told by voice instead**: a slip that could not be made (`slip_problem` `no_slip`), or has something the
  printer cannot write, such as a dish in Hindi (`names`), puts the ticket on `/to-tell`, also when the
  station has a screen
- Without Printing, or when it wants no kitchen slips, they wait in `/slips` as before
- `/board` and `/stations` answer `slips`: `off` or `no_printer` when a station has only slips on and
  nothing prints them. The screens warn about it
- A copy leaves out what was cancelled since. `all_cancelled`: nothing is left

## Known limits

- A cancellation by QR that the cook has seen comes once more when the server has it, if the kitchen's
  server knew the item
- If an order and its cancellation arrive together, the server never makes a ticket for the item. A board
  that had both by QR stops showing "Stop making these" about 20 seconds after they arrive, seen or not
- An owner's or manager's change to a course from a computer without an outlet, in a restaurant with
  several outlets, has no printer to go to: it goes on the "Tell the kitchen" list. So does each order that
  a guest sent by QR, because it has no device and so no outlet. Whoever builds several outlets (D14) has
  to give it one
- A station without a screen has nobody to tap "Ready". Its items stay open until somebody taps
  "Served" or Orders says so. `/board` counts them in `stations[].openTickets`
- Switched on in the middle of service, it gets an earlier order when that order next changes, with all
  its lines. Some may be cooked already
- Finished work and answers to repeats (`dk_kitchen_changes`) are kept for good

## Staff routes under `/api/docks/kitchen`

The bodies are in `api/input.ts`, and what a ticket looks like in `api/views.ts`. A refusal is
`409 { refusal: { reason, ... } }`. Retry with the same record id: it is saved once.

| Route | Who | |
|---|---|---|
| `GET /board?station=` | everyone | Open tickets, oldest first. Follow `next`, or some are missing |
| `GET /done`, `/orders/:id`, `/stations` | everyone | Finished, one order, stations |
| `GET /to-tell`, `/slips` | everyone | Not said aloud yet, slips that Printing did not take |
| `POST /tickets` | kitchen, takes orders | Type a ticket, or more for one typed here |
| `POST /orders/:id/cancel` | the same | Only for typed orders. Others: `not_typed_here` |
| `POST /orders/:id/hold`, `/release` | the same | One course |
| `POST /tickets/told`, `/tickets/:id/copy`, `/slips/printed` | the same | |
| `POST /tickets/seen` | kitchen | |
| `POST /items/move` | kitchen, "Served" also takes orders | `from` is what the screen showed. `moved_by_someone`: load again |
| `POST /items/more-time` | kitchen | Up to 240 minutes in all |
| `POST /items/problem` | kitchen, takes orders | `problem: null` when solved |
| `POST /sold-out` | right `stock.mark` | Menu does it. `not_available` without Menu |
| `GET /routing` | everyone | The menu that is on now, with the chosen stations |
| `PUT /routing`, `POST` and `PATCH /stations`, `/stations/:id/archive` | owner, manager | |

"Kitchen" is the kitchen role, managers and owners. "Takes orders" is waiters, cashiers, managers and
owners.

Records saved without internet follow the same roles, and are checked again on arrival.

Run the tests with `node tools/dock-matrix-test/run.mjs kitchen`.
