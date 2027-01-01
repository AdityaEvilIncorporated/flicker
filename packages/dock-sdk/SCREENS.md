# Screens of a dock

The apps find a dock's screens by path, so nothing in `apps/` changes. See `docks/hello/ui`.

- `ui/dock.ts` (staff app): `defineDockUi({ id, screens, parts })` as the default export, with the
  manifest's `id`. Import each screen with `load: () => import('./X')`, so the file stays small.
- `ui/diner.ts` (diner app): `defineDinerUi({ id, screens })`.
- `roles` only hides an entry. Every route still needs `requirePermission`. `nav: true` puts a screen
  in the bottom bar (room for three) and `landsFor` starts roles there. With `nav: 'last'` it gets a
  place only if one is left, and is always in the menu of a wide screen.
- The home screen lists what is not in the bar, under Today, Guests or Set up (`group`). Beside the
  title stands how it is now (`now`, a component that shows text) or two or three words (`hint`).
- A screen gets `canChange`, false while the dock is off, stopped or read-only: show records, offer no
  changes. `canFinish` is also true while it is read-only: use it for what ends open work, the same
  as the routes in `whenReadOnly.finishes`. `onlyNew: true` leaves a screen that only begins something
  out of the menu then. A part gets `canChange` too.
  Only the owner and managers are shown the screens of a switched-off dock.
- Use `callServer` or `useServer`. They send the record id. Pass `background: true` for a request no
  person asked for, or the device never locks.
- `<DockSlot name="table.card" context={{ tableId }} />` shows what other docks registered in `parts`
  for that name, without an import either way. A part for `home.figures` or `home.needs` is an `<li>`.
  On a diner's page it is `<DinerSlot>`, and `parts` in `ui/diner.ts`. The page asks the server first
  whether there is something to show: a diner's phone does not know which docks are on. `guestDocks` in
  a public route says it, for `only` on the slot.
- With `onPick` the page also takes something from a part, such as an offer for the bill that it makes
  (`billing.offers`). Its shape is in the contract of the part's dock in `packages/schemas/src/docks`.
- `parts` for `app.always` are on every page, and those for `app.kitchen-screen` on every page of a
  device marked as a kitchen screen. For what must not wait for its own screen, such as a sound.
- `locked: { path, load }` is what such a device shows while it is locked. Only one dock can have it. The
  component gets `LockedProps`: `ask(wish)` asks for a PIN, then `path` opens and reads the wish with
  `takeWish(dockId)`. It can read only the dock's `registerLockedRoutes`, at `/api/locked/docks/<id>`.
- Live updates are scoped to the enclosing dock automatically. Pass `{ live: true }` (or
  `{ live: { recordIds, settings } }`) to `useServer`, or call `useDockLive(onUpdate, options)` for
  custom loading. Both also hear `reload` after a connection gap. `useServer` loads in the background,
  asks once for changes that come close together, and tries again by itself when a load fails.
  For records that change in bulk pass `liveEveryMs` too: the first change loads at once, later ones
  at most once in that time, with one load after the last. `exceptIds` leaves notices out.
- Who is signed in and which docks are on: `useSignedIn()`. It asks nothing, so it works offline.
- The server side must say what changed: `tellScreens` for staff, `tellVisits` for diners' phones. See
  `packages/station/live/README.md`.

## Without internet

The app gives screens the device it runs on. `useDevice()` is undefined in a browser that is no shared
device, such as an owner's own computer: there a change still needs the internet. Orders is the
example (`docks/orders/ui/staff`).

- **Show what was loaded last:** `useServer(path, { keep: true })`, for the few addresses the screen
  cannot do without. The copy belongs to the person who is signed in, with the role they have, and
  goes when either changes or the device is removed. Say how old it is with `loadedAt`.
  `useKeepReady(paths, maxAgeMs)` loads what will be needed next, `useKept(path)` reads a copy, and
  `useKeptChange(path)` puts the server's answer to a change into one.
- **Save:** `await device.save(kind, body, id)` with a kind of your own dock from `defineSyncKind`.
  Make the `id` when the form opens. If it fails, nothing was saved: show `deviceProblem(error)`.
  Import the kind's schema as a type only, or the screen loads all of Zod.
- **A manager's PIN:** `device.approvers(action)` are those whose PIN works here without internet, and
  `device.approve({ staffId, pin, action, recordId })` checks it. Give the answer to `save` as the last
  argument, with the same id. `docks/orders/ui/staff/Cancel.tsx` is the example.
- **No answer is not "no".** Give a change `timeoutMs`. When `isNoAnswer(error)`, save the same change
  on the device under the same id. The server must know it again: the route and `save` of the kind
  have to give the same record, so compare what they store in a test.
- **Someone else on the server.** After a PIN that only the device checked, the server still has the
  person before. Until it has heard, `callServer` ends every call as if there were no answer and
  `useOnline()` is false, so a screen has nothing extra to do. Do not use `fetch` yourself.
- **Order matters.** If a record that is still on the device has to go first, save the next one there
  too, also with internet.
- **Show it:** `useDeviceRecords()` are this device's records, and `useOpenRecords()` those that the
  server holds or wants looked at. Lay them over the server's answer, and mark what is not sent yet.
  `reasonText(reason, own)` gives plain words. Put your dock's words in `ui/records.ts` as `reasons`,
  with `kinds` for the list of saved records and for passing them on by QR.
- **For the cook:** a dock whose records mean work for the kitchen says so in `forKitchen` of
  `ui/records.ts`: by kind, a function from the record to `KitchenNews` (in the schemas). Kitchen reads them
  with `useKitchenNews()`, so that an order by QR is on its board before the server has it, and neither
  imports the other. Set `seenBy: 'kitchen.tickets'` on those kinds, or the cook is not told when one held
  by the server was decided.
- **What needs the internet** is switched off with `useOnline()` and a line that says why. It is not
  hidden.
