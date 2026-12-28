# Hello Notes (`hello`)

Sample standalone dock (number `900`) proving the dock kit end to end.

- Table: `dk_hello_notes` (protected with `app.protect`, no `DELETE` grant)
- Routes: `GET /api/docks/hello/notes`, `POST /api/docks/hello/notes`, `PATCH /api/docks/hello/notes/:id/close`
- Open items: any note with `status = 'open'` blocks unconfirmed disabling
- Switched off: writes return `403`; existing notes stay readable (`200`)

Run this dock's tests with `node tools/dock-matrix-test/run.mjs hello`.
