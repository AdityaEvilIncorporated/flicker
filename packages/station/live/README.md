# Live updates

One long answer per open page (`GET /api/live`, server-sent events). It says what changed, with ids only. The page then asks for the record itself, so the usual rights apply. No polling: Cloudflare's free plan counts every request.

## In a dock

```ts
await sendEvent(tx, session, ordersManifest, { ... }); // for other docks
tellScreens(session, ordersManifest, order.id); // for open screens
```

Works in routes and in event handlers. The notice leaves when the request or the delivery is finished. A failed delivery sends none. A failed request may still send one, which only makes screens look once for nothing. Without this call, other people's screens stay as they are.

## In a page

```ts
import { BACKGROUND_HEADERS, connectLive } from '@flicker/station/live/client';

const live = connectLive({
  onReload: () => loadEverything(), // first connection, and after a gap
  onChange: (notices) => loadAgain(notices), // only what this screen shows
  onSignedOut: () => showPinScreen(),
});
```

- Open one connection per page and share it. After sign-in, open a new one. Call `retryNow()` on the browser's `online` event.
- Load data in `onReload`, not before it. A change between loading and connecting would be missed.
- Skip notices about docks and records the screen does not show. Every request counts.
- Requests the page makes by itself, also those that answer a notice, send `BACKGROUND_HEADERS`. Without them the device never locks.

| Notice | Then load |
|---|---|
| `record` with `dockId` and `recordId` | That record |
| `switches` | `GET /api/docks/switches` |
| `settings` with `dockId` | What the screen uses of them |

## What to expect

- The hub is in memory, for one server process. It keeps the last 200 notices per restaurant for pages that lost their connection for a moment. After a restart, or a longer gap, a page gets `reload`.
- Architecture asks for numbers from the clock, so that a restart is noticed (L-089). Here a name made up at each start does that, and also holds if the clock is set back.
- A lock, sign-out, removed device or changed staff member is checked at once. After a change of role the page connects again and gets `reload`. Every connection is also checked every 30 seconds, which covers the idle lock, a new owner PIN and sign-ins ended from another browser.
- At most 10 connections per sign-in and 200 per restaurant.
- Code that changes a switch elsewhere, such as the admin panel, must call `hub.publish(tenantId, { kind: 'switches' })`, or `publishAll` for an emergency stop.
