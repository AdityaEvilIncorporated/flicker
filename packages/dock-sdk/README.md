# @flicker/dock-sdk

A dock has a manifest and its own `dk_<id>_*` tables, and never imports another dock. To create one:

```sh
pnpm create:dock <id> <number> "<Name>"
```

It makes `docks/<id>/`. `db:migrate` finds the files in `db/migrations/` (`NNNN_name.sql`) by itself.

## Manifest rules

Checked by `dockManifestSchema`:

- `id`: lowercase slug (`^[a-z][a-z0-9-]{0,62}$`), matching the folder name (`switches` is reserved)
- `number`: unique positive integer. `name`: no `&`, `<`, or `>` (L-053)
- `tables`: every table starts with `dk_<id_with_underscores>_`
- `capabilities`: `{ provides, requires }`; each has one provider
- `requiresDocks`: docks it cannot work without. It is `missing_dependency` until they are on
- `usesDocks` (optional): docks it asks when they are there. Without them it works, with less
- `events`: `{ sends, consumes }` (ids only, never personal data)
- `settings`: typed `{ label, type, default }` entries. `setupQuestions` (asked at signup; `key` names the setting the answer goes into): at most 3
- `offline` and `behaviour`: as in `docks/hello/manifest.ts`

## Switch order and guard rules

Switches live in `flicker_control`. `flicker_app` can only turn a dock on or off, never approve or stop it.
The state is worked out fresh on **every request**, in this order: `stopped` (emergency stop),
`unapproved`, `off`, `missing_dependency` (something it needs is not `on`), `read_only`, `on`.

`dockGuardMiddleware` sets `X-Dock-State` on every response:

| State | `GET` / `HEAD` | Writes (`POST`/`PUT`/`PATCH`/`DELETE`) |
|---|---|---|
| `on` | Allowed | Allowed |
| `off`, `stopped`, `missing_dependency` | Allowed (old records stay readable) | `403 FORBIDDEN` |
| `read_only` | Allowed | `403 FORBIDDEN`, except what finishes open work |
| `unapproved` | `403 FORBIDDEN` | `403 FORBIDDEN` |

### Read-only

A dock is `read_only` once its payment is a week late, its trial has ended or the day a superadmin chose
for its removal has passed, and when one it needs is. What was begun before can still be finished. Name
the routes for that, exactly as they are registered (a test checks that each exists):

```ts
whenReadOnly: { finishes: ['POST /orders/:orderId/cancel', 'PATCH /orders/:orderId/stage'] },
```

- List only what ends or moves on something that is there. A route that can also begin something does
  not belong in the list
- A read-only dock answers other docks' lookups, and changes whose contract is marked `finishing(...)`.
  One that is read-only itself may ask it for anything, so that open work ends in both
- `publicPages` names the public pages that stay open, for a guest who comes back to an open order. Such
  a page asks `deps.isReadOnly(c)` and lets nobody begin something new
- In an event handler, `mayBegin` is false when the dock must begin nothing new
- A route that can finish or begin, such as a bill for an order, asks `deps.readOnlySince(c)` and lets
  only older things through. Records from devices have `readOnlySince` in their context. See
  `docks/billing`
- Records from offline devices: `finishes` in `packages/station/offline/README.md`

A search by name or phone uses `POST`, so what people type stays out of addresses and logs (L-151).
Mark that route as a read and it keeps working when the dock is off:

```ts
app.post('/notes/search', asRead(requirePermission('...'), handler));
```

Only a `POST` that changes nothing can be marked. If another route also fits the address, such as
`/notes/:id` or an `app.all`, the request still counts as a write. It sends `X-Record-Id` like any `POST`.

## Host endpoints

`mountDocks(app, docks, { controlDb, dataDb, resolveSession })` mounts:

- `GET /api/docks/switches` — current resolved snapshot for the session's restaurant, with `orderingStoppedAt` (null: on)
- `POST /api/docks/:dockId/disable` — needs approval (`403` otherwise). Answers `409` and changes
  nothing if items are open or other docks need this one, unless `{ confirm: true }` is sent.
  - `affectedDocks`: `{ dockId, name }` of each dock that works now and would stop taking new work
  - `openItems` and `openItemsTotal`: the newest open items, and how many there are in all
  - `newlyOpenedItems`: work that opened while the dock was being turned off
  - `openItemsUnreadable: true`: the dock could not list its items (the total is then `null` or old).
    `confirm` still turns it off

  A write already running can finish just after the dock is off. Plan for that where money is held.
- `POST /api/docks/:dockId/enable` — also switches on approved, unstopped docks that this one needs (returning `enabledDocks`); refused with `403` if stopped, not approved, or a need is missing, unapproved, or stopped
- `/api/docks/<id>/*` — the dock's own routes, behind the guard

`mountDocks` does not check roles. `apps/api` lets only owners and managers call `/enable` and
`/disable`. A dock checks its own routes with `requirePermission('bills.void')` from
`@flicker/station/staff`, and spends a manager's approval with `useApproval`.

A request may hold 64 KB. A dock lists a route that needs more, and passes the same limit to
`readJson`: `largerBodies: [{ path: '/import', maxBytes: 1024 * 1024 }]` in `defineDock`.

Screens, and what they show from other docks: `SCREENS.md`.

## Calls between docks

The contracts are in `packages/schemas/src/docks`. Answer your own:

```ts
offers: answerCalls(ordersCalls)({
  takeOrder: { staff: 'orders.take', answer: async ({ tx, session, caller }, input) => { ... } },
```

`await deps.readBusiness(c)` gives the restaurant's name and legal details for a bill, or null until it is
approved and has given them. Ask before you open a transaction. Never show them to diners.

Ask another dock, which `requiresDocks` or `usesDocks` must name:

```ts
const orders = deps.callDock(c, 'orders', ordersCalls, tx); // in a route
const orders = callDock('orders', ordersCalls); // in an event handler, from its context
const answer = await orders.takeOrder({ changeId, ... });
if (!answer.ok) // your choice: go on without it, or throw to undo everything
```

- In a transaction, pass its `tx`: both docks' changes are saved together or not at all. Otherwise
  leave it out. Forgetting it throws, and so does a second transaction inside the first (L-067)
- A refusal or an error undoes what the other dock did and nothing of yours. `await` each call before
  your next query, and never put your own queries beside it in a `Promise.all`: nothing is saved then
- The base checks the switches, the kind of caller and the right in `staff`. Check anything finer in
  `answer`, and refuse there rather than throw. A lookup cannot write
- The base remembers each `changeId` for 400 days. The same kind of caller asking the same again gets the
  first answer, also when the dock is off since. Anything else with that id is `id_used`
- Before you change a sitting or save something on it, and before you lock any row, take
  `await lockSittings(tx, session, [sittingId])`. Then read it: it may have ended while you waited.
  If the answer names another sitting, they joined that party: lock that id too and read again
- A record made without internet asks through `callDock` from its context, as whoever made it. If a
  manager had to accept it, `caller.acceptedBy` is that manager, and the right of either is enough
- Public pages cannot ask other docks. Diner routes can, as `diner`. Until the other dock exists, test
  with `standInDock` (`@flicker/dock-sdk/testing`) around `fakeMenu`

## Pages for diners

`registerRoutes` is for signed-in staff only. A dock offers anything else through two more functions,
on addresses of their own (more in `packages/station/public/README.md`):

```ts
registerPublicRoutes(app, deps) {}, // anyone with the code: deps.getPlace(c); `app` has only `get`
registerDinerRoutes(app, deps) {}, // a phone with an open visit: deps.getVisit(c)
```

- A public answer is kept by phones for a minute, and its route never sees a cookie. When the dock is
  off or read-only it is 403. Diner routes follow the table above
- A transaction that saves something for a diner starts with `confirmVisit(tx, visit)`, or with
  `lockSittings` and then `confirmVisit`. Show a diner only what belongs to their visit or place

### When ordering in the app is off

A superadmin can turn off ordering in the app, for one restaurant or for all (admin panel; the columns
`tenants.ordering_stopped_at` and `ordering_control.stopped_at`). No dock is switched off: staff, menus,
WhatsApp and waiter calls go on, and so do orders already sent. A route by which a diner sends a **new**
order must ask `deps.isOrderingStopped(c)` and refuse, after it has looked for a repeat of an order it
already has. It is there for public and diner routes and asks the database nothing extra. Work from a
device without internet finds `orderingStoppedAt` in the context of `save`.

Staff screens: `useSignedIn().orderingOff`, and `<OrderingOff />` from `@flicker/ui` says it. Open pages
hear of it at once: staff by the `switches` notice, diners by `reload` (`reloadDiners`).

## A locked kitchen screen

`registerLockedRoutes(app, deps)` has only `get`, at `/api/locked/docks/<id>`. A device marked as a kitchen
screen reads it while nobody is signed in, so there is no principal and no `callDock`. Anyone who walks
past can read the answer: name each field, and leave out customers and prices. When the dock is off it
is 403. See `docks/kitchen`.

## Setting up while the request waits

A new owner can prepare the restaurant before it is approved. The app then sends `X-Preparing: 1` (or
`?preparing=1` where no header can be sent), and the server finds their waiting restaurant from the
sign-in. A dock opts in with `setup`:

- `routes`: the staff routes open then, such as `PUT /items/:id`. Every other one refuses. List nothing
  that sells or that a guest could see
- `changeLog`: the dock's table that gets a row with every such change. Together with the activity log
  and the messages between docks it is limited until the approval (`apps/api/src/signup/room.ts`)
- `steps(ctx)`: what the owner's list shows, with what is there now. `afterApproval` keeps a step out
  until the request is approved, such as a practice order. `needsOrdering` keeps it out while our team
  has turned off ordering in the app
- A text setting asked at setup lists its answers in `setupQuestions[].choices`, in the owner's words

## Several windows

All windows of a browser share one sign-in, so another one may open a different restaurant. Every save
through `callServer` therefore names the restaurant on the screen (`X-Restaurant`). If the sign-in is
for another one by then, the server saves nothing and answers `OTHER_RESTAURANT` in plain words. A
save that uses `fetch` itself adds `restaurantHeader()`. The header can only stop a save: the
restaurant still comes from the sign-in.

## Work by the clock

For what falls due (a call nobody answered), give `defineDock` an `onTick({ tx, session, now })`. The
server runs it every 5 seconds for each restaurant, also after a restart, so tell what is due from the
database, never from memory. `tellScreens` works in it. It runs for every restaurant whatever its
switches say, so keep it to cheap, harmless work.

## Lists

A list never stops early without saying so. `docks/hello` shows how:

- `pageInput` reads `after` and `limit` (50, at most 200), and `toPage` works out `next`
- Answer `{ notes, total, next }`. The screen sends `next` back as `after`; `null` is the last page
- Sort by time, then id, and compare times inside Postgres: a JavaScript date would skip rows
- `openItems` returns `{ items, total }`, where `items` may stop at the newest 50. `[]` means none

## Migrations

The lint lets a dock migration do only this, and only to its own `dk_<id>_*` tables and functions:
create or alter a table, create an index, trigger or function, `UPDATE`, grant or revoke, and
`SELECT app.protect('...')`. `DO` blocks are refused. A function has its body between `$$`, without
`EXECUTE`, `SECURITY DEFINER`, `GRANT`, `REVOKE`, `ALTER`, `DROP` or `CREATE`. For anything else, ask
for a base migration. `COMMIT` and `BEGIN` are refused too: each file already runs in one transaction.

## Testing a dock

List every table in `manifest.ts` and give it a case in `tests/isolation.ts`, to prove that two
restaurants stay apart in it.
Use `testDatabases({ extraDataMigrationDirs: [migrationsDir] })` from `@flicker/db/testing` for your
own tests, and check your Drizzle tables with `schemaDrift`.
`runDockMatrix` from `@flicker/dock-sdk/testing` proves that your dock works alone and beside a peer that
is off, and that it behaves as in the table above in every state. Pass `probeSearch` if it has a search,
and `hasOpenItems: false` if it never has anything open (it is then turned off without a question).

- `pnpm docks:lint` — validates manifests and refuses any cross-dock import (code or CSS), dependency or table
- `node tools/dock-matrix-test/run.mjs <dock-id>` — runs one dock's tests
