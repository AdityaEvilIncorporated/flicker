# Billing and GST (`billing`)

Dock number 3. Table prefix: `dk_billing_`.

## Behaviour

- Alone: runs independently without other docks.
- Switched off: writes are blocked (`403`); existing records stay readable (`200`).

## Next steps

1. Add numbered SQL migrations under `db/migrations/` and call `SELECT app.protect('...')`.
2. List each table in `manifest.ts` and give it a case in `tests/isolation.ts`. `pnpm check` fails until you do.
3. Add `schemaDrift` and `runDockMatrix` checks in `tests/dock.test.ts`.
4. Run `pnpm docks:lint` and `node tools/dock-matrix-test/run.mjs billing`.
