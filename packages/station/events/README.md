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

## Receive

```ts
export const kitchenEvents = defineEventConsumer(kitchenManifest, {
  'orders.order.created': async ({ tx, session, event }) => { ... },
});
```

Pass it to the server beside the dock: `docks: [kitchenDock], eventConsumers: [kitchenEvents]`. The server does not start if a dock lists an event it has no handler for.

In a handler:

- Work only through `tx`. The work and the mark "delivered" are saved together, so an event has one effect. Anything outside `tx` could happen twice.
- No outside services (L-067). It is stopped after 8 seconds.
- To send another event, use `event.id` as its `changeId`. Two docks must not answer each other for ever.

## What to expect

- Delivery takes a moment after the request. Anything missed is found within 15 seconds, also after a restart.
- A failed handler is tried again after 5 seconds, then longer each time, up to an hour. It never gives up. Look for `events.delivery_failed` in the log.
- Events about one record reach a dock in order, so a failing one holds back later ones for that record and dock only.
- Emergency stop, or something it needs is off: events wait. Switched off or not approved: events are skipped, and do not arrive when it is switched on again.
- Handlers run as `flicker_app`, for one restaurant at a time, with the same rights as the dock's routes.
