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
- `ui/index.tsx` — React components built with `@flicker/ui`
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

## Host endpoints

`mountDocks(app, docks, { controlDb, dataDb, resolveSession })` mounts:

- `GET /api/docks/switches` — current resolved snapshot for the session's restaurant
- `POST /api/docks/:dockId/disable` — requires approval (`403` otherwise without running `openItems`),
  checks `dock.openItems(ctx)` first (`409` unless `{ confirm: true }` or none open), and re-checks
  returning `newlyOpenedItems` if work opened concurrently. If the dock cannot list its items the
  answer has `openItemsUnreadable: true`, and `confirm` still turns it off. A write already running
  can finish just after the dock is off, so docks that hold money must plan for that.
- `POST /api/docks/:dockId/enable` — atomically checks stopped, approved, and dependencies inside
  one transaction (`403` otherwise).
- `/api/docks/<id>/*` — dock routes behind `dockGuardMiddleware` (`/disable` and `/enable` reserved)

`mountDocks` does not check roles. `apps/api` lets only owners and managers call `/enable` and
`/disable`. A dock checks its own routes with `requirePermission('bills.void')` from
`@flicker/station/staff`, and spends a manager's approval with `useApproval`.

A screen that refreshes by itself sends `X-Background: 1` with those requests. Without it, they count
as someone using the device and it never locks.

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

## Checks

- `pnpm docks:lint` — validates manifests and refuses any cross-dock import or dependency
- `node tools/dock-matrix-test/run.mjs <dock-id>` — runs one dock's tests
