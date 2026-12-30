# Offline storage and sync

A record is saved on the device first, always, and then sent. It leaves the waiting list only when the server says it has it. `client/` runs in the browser, `server/` in the API, `wire.ts` is what they say to each other.

## In a dock: the server

```ts
export const addOrder = defineSyncKind({
  kind: 'orders.order.add', // starts with the dock's id
  dockId: 'orders',
  permission: 'orders.take', // checked again on arrival; of a list, any one is enough; 'any_role' for everyone
  body: orderInput, // z.strictObject, no restaurant field
  approval: (body) => (body.discountPaise ? 'discounts.give' : undefined),
  async save({ tx, session, record, staffId, approvedBy, accepted, log }, body) {
    // Insert with record.id. Use record.id as the changeId of sendEvent.
    return tableAlreadyPaid ? { review: 'paid_twice' } : undefined;
  },
});
```

Pass it to the server beside the dock: `syncKinds: [addOrder]`.

A record made before its dock became read-only is saved as always, however late it arrives. One made after it is held for a manager, unless the kind has `finishes: true`: for kinds that only end or move on open work, never one that can begin something. If it could do so on the side, look at `mayBegin` in the context: false for such a late record. Devices are told which kinds those are.

- Work only through `tx`, and only add rows. The work and the mark "arrived" are saved together, so a record has one effect however often it is sent.
- Money that was really taken is saved, with `review`. Never refuse it.
- `seenBy` names who else sees the record while it is held, such as the kitchen for an order.
- `throw new SyncHold('sold_out')` when a manager must decide first. With `accepted: true` a manager already has, so let it through.
- If it depends on more than the record itself whether a manager is needed, as when an order may be in the kitchen by now, ask in `save`: `await allowedBy('orders.cancel_accepted')` gives the person who made it if they may, else the manager whose PIN came with it. Nobody: `throw new SyncHold('approval_missing')`, which a copy with a PIN settles. `docks` says which docks are on.
- To do in another dock what the route does with internet, use `callDock` from the context, with `record.id` as the `changeId`. See "Asking another dock" below.
- `orderingStoppedAt` in the context: since when our team has turned off ordering in the app. Hold what a diner asked for after that. What staff entered themselves goes on.
- `await log({ action: 'orders.discount', recordId: record.id })` adds to the activity log for the person who made the record. The approval itself, and what a manager decides about a held record, are logged already.
- Changing something that exists is a new entry too ("price changed to"), with its own id. Voids and refunds need the internet and use normal routes.

### Asking another dock

```ts
async save({ tx, session, record, accepted, callDock }, body) {
  await lockSittings(tx, session, [body.sittingId]); // first, if it is about a sitting (D-019)
  const opened = await callDock('tables', tablesCalls).openSitting({ changeId: record.id, ... });
  if (!opened.ok) throw new SyncHold(opened.refusal.reason); // kept, shown, a manager decides
```

- The rules are those in `packages/dock-sdk/README.md`, "Calls between docks". Both docks' changes are saved with the record or not at all.
- You choose what a refusal means: `SyncHold` keeps the record for a manager, `review` saves it and shows it. With `accepted` a manager has already seen it: hold it again only if it cannot work without the other dock, as when that is `not_available`.
- Await one call, or query, before the next. Two at once are refused, and the record is held with the reason `failed`.
- The other dock is told who made the record, on which device, with the role they have now. For a held record that a manager accepts, the right of either of the two is enough, and `caller.acceptedBy` names the manager. If the maker has left, has another PIN by now or the device was removed, the maker is shown with the manager's role, so their old rights count for nothing. A check of its own that needs an open sign-in refuses.
- A manager's approval inside the record is not passed on. If the other dock needs one, it refuses.
- The base's own records (without `dockId`) cannot ask docks.

## In a screen: the browser

A dock's screens use the dock kit, never this client: "Without internet" in `packages/dock-sdk/SCREENS.md`. The table is for the app itself. One client for the app: `apps/web/src/offline/client.ts`.

| Need | Use |
|---|---|
| Right after `POST /api/staff-session` said yes | `signedIn({ staffId, pin })` |
| The server may be out of reach: names, then PIN | `people()`, `signInOffline({ staffId, pin })` |
| Who is using the device, touch, lock | `person()`, `touch()`, `lock()` |
| Save a record | `save(kind, body, { id?, approval?, as? })`. `as` is the person whose screen it is |
| A manager's PIN on this screen | `approve({ staffId, pin, action, recordId? })`, then pass it to `save` within 5 minutes |
| This device's own records | `records(kind?)` |
| What one person's screen loaded, shown to nobody else | `saveView(staffId, name, value)`, `readView(staffId, name)` |
| A value of the device itself | `saveCopy(name, value)`, `readCopy(name)`, and `changeCopy(name, change)` when two tabs may write it |
| A refused record that someone has looked at | `markSeen(id)`. It stays on the device |
| Badge and warnings | `status()`, `subscribe()` |

When `save` resolves the record is on the disk. When it rejects nothing was saved: say so. A full disk is always `STORAGE_FULL`. Make the `id` when the form opens, so that a double tap saves once. An approval is for one record: give `approve` the same id, or let `save` take the id from the approval.

Only a device set up by the owner works offline. An owner's email sign-in on another browser does not.

## What the server does with a record

| Status | Meaning |
|---|---|
| `saved` | Done |
| `review` | Done, and staff should look |
| `held` | Kept, not applied, until a manager decides |
| `dismissed` | A manager decided against it. Kept |

It is held, never dropped, if the person left, lost the right or has a new PIN; if the device was removed; if the dock is off; if the time is impossible; or if the dock's code failed. `GET /api/sync/records` lists what is open. `POST /api/sync/records/:id/decide` takes `accept`, `dismiss` or `seen` from whoever may cancel a bill.

A busy database or a lost connection is different: the record and all later ones stay on the device and are sent again, in order. A record that takes the database too long is tried three times, then held.

A request the server cannot read at all (400 or 413) is split, so that one bad record blocks nobody. That record is shown as not sent and goes out again at each app start and every 15 minutes, because the server may only be older than the app for a moment.

## PINs without the internet

- `signInOffline` and `approve` ask the server first. The device checks the PIN itself only when the server does not answer.
- Without an answer it works for people who entered their PIN on this device with internet in the last 14 days. Five wrong tries lock for 5 minutes. After ten wrong tries in all, `PIN_NEEDS_INTERNET`: only a right PIN with internet helps. Moving the clock does not change that.
- The device keeps one of 256 values made from the PIN, on purpose. The price: a wrong PIN has a 1 in 256 chance to pass, only when the server does not answer. Ten tries find one about 4 times in 100.
- About 39 PINs share each value. Someone who only copies the browser's files is left with about 39 PINs. Someone who also has the device can try those with internet, five for each lock, and finds the right one within about 5.5 hours. If a device is lost or was in the wrong hands, remove it and set new PINs for those who used it.
- A record passed on by QR carries a proof for that record instead of the pass. See `../qr/README.md`.
- Each record carries a pass that the server signed when the PIN was right. The server checks it, and the person's rights as they are now.
- A pass from an approval that the server checked is good for that action on that record only, for 5 minutes, and never for making records.
- An approval counts if it was given on the device that made the record or on the one that sends it.
- The limit: someone with programming tools on an unlocked till can write records in the name of anyone who used that till in the last 14 days, and approve with a manager's pass. The server still checks rights, and every record names its device.
- A new PIN, a new role or leaving takes effect on a device when it next has internet. Until then the old PIN works there, and what it makes is held on arrival.

## Two restaurants, one browser

Everything on the device is sealed with a key for each restaurant, which the server gives after a PIN sign-in and the browser will not read out. When another restaurant signs in, or the device is removed, the key, copies and people are deleted. Unsent records stay, sealed, and are sent if the first restaurant sets this browser up again. Without that they cannot be opened, so check `status().waiting` before removing or handing over a device.

Changing `FLICKER_AUTH_SECRET` makes old passes unreadable: records still waiting on devices are then held as `person_unknown`.
