# Databases

Two Postgres 16 databases. `flicker_control` holds restaurants and who may enter them. `flicker_data` holds everything a restaurant records.

| Role | Used by | Control | Data |
|---|---|---|---|
| `flicker_owner` | Migrations | Owns the tables | Owns the tables |
| `flicker_app` | The API | Reads its own restaurant | Own restaurant's rows |
| `flicker_auth` | Sign-in | Reads the signed-in person's restaurants | No access |
| `flicker_admin` | The admin panel | The restaurants this team member may see | No access |
| `flicker_jobs` | Background jobs | Lists restaurant ids, reads what is due and keeps `tenant_dues` | One restaurant at a time |

None is a superuser and none can skip row rules, the owner included.

## Using it

```ts
const db = openDatabase(url);
await db.withTenant(session, (tx) => tx.select().from(outlets));
```

`db.findPublicPlace(code)` is for a scanned code only: it finds that one code's restaurant and place, and nothing else.

`session` is built on the server from the signed-in session, never from the request. Add `{ snapshot: true }` to read many tables as they were at one moment; nothing can be changed in it. There is no way to query outside a transaction. Do not call another service inside one. If a query in it fails, nothing is saved, even if you catch the error; for a failure you expect, use `ON CONFLICT` or an inner `tx.transaction`. While an inner one is open, use only its own `tx`, and never start a second beside it: a query beside it would be undone with it, so that fails and saves nothing.

## A new table

1. Add the next file from your task's number range to `migrations/data`. Never change a file that has been applied.
2. Give it `tenant_id uuid NOT NULL`, `PRIMARY KEY (tenant_id, id)`, and `tenant_id` in every unique key and in every link to another table: `FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)`.
3. `SELECT app.protect('my_table');`, then grant each role only what it needs. Records that are never deleted get no `DELETE`.
4. Add its Drizzle names and types. Migrations are written by hand; Drizzle Kit is not used, because its numbering clashes when tasks run side by side.
5. Add it to `cases` in `separation.test.ts`, which fails if a table here has no case, no Drizzle entry or a gap in its rules.

Never number bills or orders with a Postgres sequence: all restaurants would share it. Never store files as Postgres large objects (`lo_*`): row rules do not cover them.

A migration that edits existing rows sees none, because the owner obeys the row rules. Put `ALTER TABLE x NO FORCE ROW LEVEL SECURITY` before the edit and `FORCE` after it, in the same file.

## Tests

`testDatabases()` starts a throwaway Postgres for the test file. Nothing needs installing. `cluster.url('postgres', ...)` is the superuser: use it only to make up rows.

## Commands

Addresses come from the environment. Use a direct Postgres address, not PgBouncer.

- `pnpm --filter @flicker/db db:setup`: makes the roles and empty databases. Needs `FLICKER_SETUP_URL`, a login that may create both. Roles have no password until one is set through the vault.
- `pnpm --filter @flicker/db exec tsx src/cli.ts superadmin`: makes the first superadmin. Needs `FLICKER_CONTROL_OWNER_URL`, and the email address and the name on two lines of stdin.
- `pnpm --filter @flicker/db db:migrate`: needs `FLICKER_CONTROL_OWNER_URL` and `FLICKER_DATA_OWNER_URL`.
