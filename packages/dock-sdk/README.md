# @flicker/dock-sdk

Standalone dock kit for Flicker. Every dock declares a manifest, owns its own `dk_<id>_*` tables,
never imports another dock, and runs behind per-request switch checks.

## Create a dock

```sh
pnpm create:dock <id> <number> "<Name>"
```

It makes `docks/<id>/` with `manifest.ts`, `api/`, `ui/`, `tests/` and `db/migrations/`, whose numbered
files (`NNNN_name.sql`) `db:migrate` finds by itself.

## Manifest rules

Every field from `specs/architecture.md` is validated by `dockManifestSchema`:

- `id`: lowercase slug (`^[a-z][a-z0-9-]{0,62}$`), matching the folder name (`switches` is reserved)
- `number`: unique positive integer
- `name`: no `&`, `<`, or `>` (L-053)
- `tables`: every table starts with `dk_<id_with_underscores>_`
- `capabilities`: `{ provides, requires }`; no self-require, no duplicate provider across docks
- `requiresDocks`: docks it cannot work without. It is `missing_dependency` until they are on
- `usesDocks`: docks it asks when they are there. Without them it works, with less. May be left out
- `events`: `{ sends, consumes }` (ids only, never personal data)
- `settings`: typed `{ label, type, default }` entries
- `setupQuestions`: at most 3
- `offline`: `{ mode: 'none' | 'read' | 'queue' | 'full', qrSupported }`
- `behaviour`: `{ alone, whenOff }`

## Switch order and guard rules

Switches live in `flicker_control` (`dock_controls` and `tenant_docks`). `flicker_app` can only
update `tenant_docks.enabled` and `updated_at`, never `approved` or `dock_controls`.

`resolveDockState` evaluates fresh on **every request** in this exact order:

1. `stopped` — platform emergency stop is on
2. `unapproved` — restaurant is not approved for this dock
3. `off` — restaurant switched the dock off
4. `missing_dependency` — a required dock or capability is not `on`
5. `on` — ready

`dockGuardMiddleware` sets `X-Dock-State` on every response:

| State | `GET` / `HEAD` | Writes (`POST`/`PUT`/`PATCH`/`DELETE`) |
|---|---|---|
| `on` | Allowed | Allowed |
| `off`, `stopped`, `missing_dependency` | Allowed (old records stay readable) | `403 FORBIDDEN` |
| `unapproved` | `403 FORBIDDEN` | `403 FORBIDDEN` |

A search by name or phone uses `POST`, so what people type stays out of addresses and logs (L-151).
Mark that route as a read and it keeps working when the dock is off:

```ts
app.post('/notes/search', asRead(requirePermission('...'), handler));
```

Only `POST` can be marked, and only a route that changes nothing. If any other route also fits the
address, such as `/notes/:id` or an `app.all`, the request still counts as a write. Like every
`POST`, a search sends `X-Record-Id`.

## Host endpoints

`mountDocks(app, docks, { controlDb, dataDb, resolveSession })` mounts:

- `GET /api/docks/switches` — current resolved snapshot for the session's restaurant
- `POST /api/docks/:dockId/disable` — needs approval (`403` otherwise). Answers `409` and changes
  nothing if items are open or other docks need this one, unless `{ confirm: true }` is sent.
  - `affectedDocks`: `{ dockId, name }` of each dock that works now and would stop taking new work
  - `openItems` and `openItemsTotal`: the newest open items, and how many there are in all
  - `newlyOpenedItems`: work that opened while the dock was being turned off
  - `openItemsUnreadable: true`: the dock could not list its items (the total is then `null` or old).
    `confirm` still turns it off

  A write already running can finish just after the dock is off, so docks that hold money must plan
  for that.
- `POST /api/docks/:dockId/enable` — atomically checks stopped, approved, and dependencies inside
  one transaction (`403` otherwise).
- `/api/docks/<id>/*` — dock routes behind `dockGuardMiddleware` (`/disable` and `/enable` reserved)

`mountDocks` does not check roles. `apps/api` lets only owners and managers call `/enable` and
`/disable`. A dock checks its own routes with `requirePermission('bills.void')` from
`@flicker/station/staff`, and spends a manager's approval with `useApproval`.

A screen that refreshes by itself sends `X-Background: 1` with those requests. Without it, they count
as someone using the device and it never locks.

## Calls between docks

What docks say to each other is in `packages/schemas/src/docks`. Answer your own contract:

```ts
offers: answerCalls(ordersCalls, {
  takeOrder: { staff: 'orders.take', answer: async ({ tx, session, caller }, input) => { ... } },
```

Ask another dock, which `requiresDocks` or `usesDocks` must name:

```ts
const orders = deps.callDock(c, 'orders', ordersCalls, tx); // in a route
const orders = callDock('orders', ordersCalls); // in an event handler, from its context
const answer = await orders.takeOrder({ changeId, ... });
if (!answer.ok) // your choice: go on without it, or throw to undo everything
```

- In a transaction, pass its `tx`: both docks' changes are saved together or not at all. Without one,
  leave it out. Forgetting it throws, and so does `withTenant` inside `withTenant` (L-067)
- A refusal or an error undoes what the other dock did and nothing of yours. `await` each call before
  your next query, or that query may be undone too
- The base answers `not_available` and `not_allowed`, from the switches, the kind of caller and the
  right in `staff`. Check anything finer in `answer`, and refuse there rather than throw
- The base remembers each `changeId`, so `answer` runs once for a repeat. A lookup cannot write
- Public pages cannot ask other docks. Diner routes can, as `diner`
- Until the other dock exists, test with `standInDock` from `@flicker/dock-sdk/testing` and its `fakeMenu`

## Pages for diners

`registerRoutes` is for signed-in staff only. A dock offers anything else through two more functions,
on addresses of their own, so a staff route cannot be opened to diners by mistake:

```ts
registerPublicRoutes(app, deps) {}, // anyone with the code: deps.getPlace(c); `app` has only `get`
registerDinerRoutes(app, deps) {}, // a phone with an open visit: deps.getVisit(c)
```

- A public answer is kept by phones for a minute, and its route never sees a cookie
- When the dock is off, public pages answer 403. Diner routes follow the table above
- Start each transaction that saves something for a diner with `confirmVisit(tx, visit)`
- Show a diner only what belongs to their visit or place
- Codes, visits and request limits: `packages/station/public/README.md`

## Lists

A list never stops early without saying so. `docks/hello` shows how:

- `pageInput` reads `after` and `limit` (50, at most 200), and `toPage` works out `next`
- Answer `{ notes, total, next }`. The screen sends `next` back as `after`; `null` is the last page
- Sort by time and then id, and compare times inside Postgres: a JavaScript date is less exact and
  would skip rows
- `openItems` returns `{ items, total }`, where `items` may stop at the newest 50. `[]` means none

## Migrations

The lint lets a dock migration do only this, and only to its own `dk_<id>_*` tables and functions:
create or alter a table, create an index, trigger or function, `UPDATE`, grant or revoke, and
`SELECT app.protect('...')`. `DO` blocks are refused. A function has its body between `$$`, without
`EXECUTE`, `SECURITY DEFINER`, `GRANT`, `REVOKE`, `ALTER`, `DROP` or `CREATE`. For anything else, ask
for a base migration.

`COMMIT`, `BEGIN` and other transaction commands are refused too: each file already runs in one
transaction.

## Testing a dock

List every table in `manifest.ts` and give it a case in `tests/isolation.ts`. `pnpm check` finds all
docks by itself, checks their row rules, and proves two restaurants stay apart in each table.

Use `testDatabases({ extraDataMigrationDirs: [migrationsDir] })` from `@flicker/db/testing` for your
own tests, and check your Drizzle tables with `schemaDrift`.

`runDockMatrix` from `@flicker/dock-sdk/testing` proves that your dock works alone and beside a peer that
is off, and that it behaves as in the table above in every state. Pass `probeSearch` if it has a search.

## Checks

- `pnpm docks:lint` — validates manifests and refuses any cross-dock import (code or CSS), dependency or table
- `node tools/dock-matrix-test/run.mjs <dock-id>` — runs one dock's tests
