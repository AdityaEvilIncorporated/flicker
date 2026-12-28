# @flicker/dock-sdk

Standalone dock kit for Flicker. Every dock declares a manifest, owns its own `dk_<id>_*` tables,
never imports another dock, and runs behind per-request switch checks.

## Create a dock

```sh
pnpm create:dock <id> <number> "<Name>"
```

Folders created under `docks/<id>/`:

- `manifest.ts` — validated via `defineDock(...)`
- `db/migrations/` — numbered SQL migrations (`NNNN_name.sql`), discovered by `db:migrate`
- `api/index.ts` — Hono routes using `deps.getSession(c)` and `deps.dataDb.withTenant(...)`
- `ui/index.tsx` — React components built with `@flicker/ui` (see Screens)
- `tests/dock.test.ts` — schema, two-restaurant isolation, and dock matrix tests

## Manifest rules

Every field from `specs/architecture.md` is validated by `dockManifestSchema`:

- `id`: lowercase slug (`^[a-z][a-z0-9-]{0,62}$`), matching the folder name (`switches` is reserved)
- `number`: unique positive integer
- `name`: no `&`, `<`, or `>` (L-053)
- `tables`: every table starts with `dk_<id_with_underscores>_`
- `capabilities`: `{ provides, requires }`; no self-require, no duplicate provider across docks
- `requiresDocks`: slugs only; no self-dependency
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

## Screens

The apps find a dock's screens by path, so nothing in `apps/` changes. See `docks/hello/ui`.

- `ui/dock.ts` (staff app): `defineDockUi({ id, screens, parts })` as the default export, with the
  manifest's `id`. Import each screen with `load: () => import('./X')`, so the file stays small.
- `ui/diner.ts` (diner app): `defineDinerUi({ id, screens })`.
- `roles` only hides an entry. Every route still needs `requirePermission`. `nav: true` puts a screen
  in the bottom bar (room for three) and `landsFor` starts roles there.
- A screen gets `canChange`, false while the dock is off or stopped: show records, offer no changes.
  Only the owner and managers are shown the screens of a switched-off dock.
- Use `callServer` or `useServer`. They send the record id. Pass `background: true` for a request no
  person asked for, or the device never locks.
- `<DockSlot name="table.card" context={{ tableId }} />` shows what other docks registered in `parts`
  for that name, without an import either way. A part for `home.figures` or `home.needs` is an `<li>`.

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
`SELECT app.protect('...')`. `DO` blocks, `EXECUTE` and `SECURITY DEFINER` are refused. For anything
else, ask for a base migration.

`COMMIT`, `BEGIN` and other transaction commands are refused too: each file already runs in one
transaction.

## Testing a dock

List every table in `manifest.ts` and give it a case in `tests/isolation.ts`. `pnpm check` finds all
docks by itself, checks their row rules, and proves two restaurants stay apart in each table.

Use `testDatabases({ extraDataMigrationDirs: [migrationsDir] })` from `@flicker/db/testing` for your
own tests, and check your Drizzle tables with `schemaDrift`.

Use `runDockMatrix` from `@flicker/dock-sdk/testing` to prove your dock passes:

- alone and alongside a peer dock (with the peer off)
- unapproved (`403` on reads, writes, and enable)
- emergency stopped (`403` writes, `200` reads)
- open items listed before turning off (`409` without confirm, `200` with `{ confirm: true }`)
- switched off (`403` writes, `200` reads of existing records) and re-enabled
- searchable in every state but unapproved, if you pass `probeSearch`

## Checks

- `pnpm docks:lint` — validates manifests and refuses any cross-dock import (code or CSS), dependency or table
- `node tools/dock-matrix-test/run.mjs <dock-id>` — runs one dock's tests
