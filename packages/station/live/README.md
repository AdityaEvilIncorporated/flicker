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

## Diner visits

- A phone with an open visit connects to `GET /api/visits/:visitId/live`. It is authorised only by the signed `__Host-flicker.visit.<visitId>` cookie and bound strictly to `(tenantId, visitId)`.
- Diner streams carry `record` notices only (`dockId`, `recordId` UUID) — never `switches`, `settings`, names, prices, phones, or notes.
- Staff broadcasts (`tellScreens`, `publish`, `publishAll`) never reach diner phones. Use `tellVisit(visit, manifest, recordId)` or `tellVisits(session, manifest, recordId, visitIds)` for diner updates (for example, phones sharing a table cart).
- `endVisits` (also called by `replaceCode` and `retireCode`) triggers `tellVisitsEnded`, so affected phones receive `event: visit_ended`, stop reconnecting, and their channel is removed right after the transaction finishes. Heartbeats skip diner rate limiters and spread DB checks across `beatMs` (`jitter: true`).
- Limits: at most 5 connections per visit and 500 diner connections per restaurant. Transient database errors close the stream without `visit_ended` so the phone backs off and retries.

## Measured scale (local Node 24.24.0 + Postgres 16)

With 500 concurrent diner SSE connections against the real Hono API and Postgres (server and 500 `fetch` clients in one Node process, `ulimit -n 4096`):

- 500 HTTP requests made (1 per open phone; the 501st returned `429`). By contrast, polling every 2s from 500 phones would exhaust the 100,000/day free Cloudflare limit in ~7 minutes; 1,000 visits/day opening 1–2 SSE streams each uses 1–2% of the daily limit.
- Open all 500: `1,726.6 ms`. Fan out 500 individual `publishVisit` updates: `26.6 ms`.
- Steady-state p99 event-loop lag: `18.96 ms`.
- Memory delta (server + all 500 clients combined): `+47.88 MB` RSS (`98.1 KB`/phone), `+31.36 MB` heap (`64.2 KB`/phone).
- End all 500 visits (`endVisits` + `recheckVisits`): `346.8 ms`, all 500 received `event: visit_ended`, `counts()` returned `{ staff: 0, diners: 0, visitChannels: 0 }`.
- Steady-state DB check rate at default `beatMs = 30_000` with jitter: `16.7` checks/s (`33.3` primary-key lookups/s across `diner_visits` and `tenants`).
- Note: tested on loopback, not yet on an actual Google `e2-micro` VM or through Cloudflare Tunnel.

