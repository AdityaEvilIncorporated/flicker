# Screens of a dock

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
- Live updates are scoped to the enclosing dock automatically. Pass `{ live: true }` (or
  `{ live: { recordIds, settings } }`) to `useServer`, or call `useDockLive(onUpdate, options)` for
  custom loading. Both also hear `reload` after a connection gap. `useServer` loads in the background,
  asks once for changes that come close together, and tries again by itself when a load fails.
- The server side must say what changed: `tellScreens` for staff, `tellVisits` for diners' phones. See
  `packages/station/live/README.md`.
