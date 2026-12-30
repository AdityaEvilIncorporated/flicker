# Kitchen (`kitchen`)

Dock number 6. Table prefix `dk_kitchen_`. Alone, staff type tickets. With Orders, accepted orders
come by themselves. When it is off, old tickets can be read and nothing changes.

## Asking it from another dock

`kitchenCalls` in `packages/schemas/src/docks`: `takeTicket`, `cancelLines`, `holdCourse`,
`releaseCourse` and `readItemStates`. Events: `kitchen.order.items_changed` whenever something about an
order changed, and `kitchen.order.ready` when all that is still wanted is ready.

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
  not made any more. This happens once: what the cook puts back afterwards stays, also when Orders sends
  another event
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
for what has not been said aloud. Nothing is saved without internet.

New tickets sound on every page of the app for the kitchen role, and for anyone on a kitchen screen
(`Ring.tsx`).

## A kitchen screen that locks

An owner or manager marks a device in Settings, Devices. Locked, it goes on showing `BoardView` and
sounding, through `GET /api/locked/docks/kitchen/board`. That is the only address of this dock it can
read, and `readLockedBoard` names each field it gets: anyone near it can read them, so add none about a
customer, a price or another dock. A tap that changes something asks for a PIN, and the board does it
once that person is signed in, with their own rights.

What staff type as a ticket's title, and notes for the cook, are shown as they are.

## Known limits

- Food put back before Orders' first "served" event arrives is still cleared by that event

- **Nothing prints yet** (D07). Slips wait in `/slips`. A station with only slips hears nothing until then,
  so its screen has to warn about that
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
| `GET /to-tell`, `/slips` | everyone | Not said aloud yet, not printed yet |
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

Run the tests with `node tools/dock-matrix-test/run.mjs kitchen`.
