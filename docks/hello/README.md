# Hello Notes (`hello`)

Sample standalone dock (number `900`) proving the dock kit end to end.

- Table: `dk_hello_notes` (protected with `app.protect`, no `DELETE` grant)
- Routes under `/api/docks/hello`: `GET /notes`, `POST /notes`, `POST /notes/search` (a read, so it works when the dock is off), `PATCH /notes/:id/close`
- Lists answer `{ notes, total, next }`, newest first. Send `next` back as `after` for the next page
- Open items: any note with `status = 'open'` blocks unconfirmed disabling. The newest 50 are listed, all are counted
- Switched off: writes return `403`; existing notes stay readable (`200`)

Run this dock's tests with `node tools/dock-matrix-test/run.mjs hello`.
