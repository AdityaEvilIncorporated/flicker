# Messages between docks

A dock tells the others that something happened, without knowing who listens. Events hold ids only.

## Send

In the transaction that makes the change, after changing the record:

```ts
await sendEvent(tx, session, ordersManifest, {
  type: 'orders.order.created', // must be in events.sends
  recordId: order.id,
  changeId, // the request's c.get('recordId')
});
```

`changeId` is what makes a repeat harmless. A device sends the same id again after being offline, and no second event is saved. Never make up a new one for a retry.

Each edit needs its own id. Only the request that creates a record may use the record's id. `readJson` makes a body's `id` equal the request's record id, so an edit must not send the record's id as `id`: put it in the address. Otherwise the second edit looks like a repeat and its event is dropped without an error. `sendEvent` answers `repeat: true` when that happens.

For one change that touches many records, `sendEvents` takes `recordIds` and saves them together.

## Receive

```ts
export const kitchenEvents = defineEventConsumer(kitchenManifest, {
  'orders.order.created': async ({ tx, session, event }) => { ... },
});
```

Pass it to the server beside the dock: `docks: [kitchenDock], eventConsumers: [kitchenEvents]`. The server does not start if a dock lists an event it has no handler for.

In a handler:

- Work only through `tx`. The work and the mark "delivered" are saved together, so an event has one effect. Anything outside `tx` could happen twice.
- No outside services (L-067). It is stopped after 5 seconds, and one query after 4.
- To ask another dock, use `callDock` from the context (see the dock kit README). It works through the same `tx`.
- `mayBegin` is false while your dock is read-only and the sender still works. Then change only what is there already, such as stopping a line, and begin nothing, such as a ticket.
- To send another event, use `event.id` as its `changeId`. Two docks must not answer each other for ever.

## What to expect

- Delivery takes a moment after the request. Anything missed is found within 15 seconds, also after a restart.
- A failed handler is tried again after 5 seconds, then longer each time, up to an hour. It never gives up, and other docks carry on meanwhile. A dock whose handlers hang rests for up to 5 minutes at a time. Look for `events.delivery_failed` in the log.
- Events about one record reach a dock in order, so a failing one holds back later ones for that record and dock only.
- Emergency stop, or something it needs is off: events wait. Switched off or not approved: events are skipped, also those waiting for a retry, and do not arrive when it is switched on again. The switch is noticed within about 15 seconds.
- Read-only: events arrive as always.
- Handlers run as `flicker_app`, for one restaurant at a time, with the same rights as the dock's routes.
