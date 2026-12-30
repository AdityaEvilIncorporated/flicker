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

- Open one connection per page and share it. After sign-in, open a new one. `keepConnected(live)` from the dock kit reconnects it when the device is online again or a sleeping phone wakes.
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

## A locked kitchen screen

`GET /api/locked/live/:dockId`, for a device marked as a kitchen screen while nobody is signed in on it, and only for a dock with locked routes. It hears `record` and `settings` notices of that dock and `switches`, on a channel with numbers of its own. It ends when the device is removed or loses the mark, or when whoever signed in last is stopped.

## Diner visits

- A phone with an open visit connects to `GET /api/visits/:visitId/live`. It is authorised only by the signed `__Host-flicker.visit.<visitId>` cookie and bound strictly to `(tenantId, visitId)`.
- Diner streams carry `record` notices only (`dockId`, `recordId` UUID) — never `switches`, `settings`, names, prices, phones, or notes.
- Staff broadcasts (`tellScreens`, `publish`, `publishAll`) never reach diner phones. Use `tellVisit(visit, manifest, recordId)` or `tellVisits(session, manifest, recordId, visitIds)` for diner updates (for example, phones sharing a table cart).
- `endVisits` (also called by `replaceCode` and `retireCode`) triggers `tellVisitsEnded`, so affected phones receive `event: visit_ended`, stop reconnecting, and their channel is removed right after the transaction finishes. Heartbeats skip diner rate limiters and spread DB checks across `beatMs` (`jitter: true`).
- Limits: at most 5 connections per visit, 500 diner connections per restaurant and 2,000 on the server. One internet address gets at most 250 in one restaurant and 500 on the server, so one person with a leaked code cannot shut other tables out, and 200 phones on the restaurant's Wi-Fi still fit. Staff connections are counted apart, so phones never take their place. Transient database errors close the stream without `visit_ended` so the phone backs off and retries.

## Public pages

A page behind a printed code, open without a visit, connects to `GET /api/public/:code/live`. `tellPublic(session, manifest, recordId)` reaches every such page of the restaurant, so tell only of what the page shows to anyone. It ends when the code is replaced, within the 30 seconds between two checks. Limits, counted apart from visits: 300 pages per restaurant, 1,000 on the server, and 150 and 300 for one internet address. A page that is refused works on without it.

## Asking all diners' phones to look again

`reloadDiners(tenantId)` sends `reload` to every open visit and public page of a restaurant, or of all restaurants without an id. The phones are told over 10 seconds, not all at once, and a phone that comes back later is told too. It is for something our team changes that is no dock's record, such as turning off ordering in the app.

## How many phones

Tried on 2026-12-29 on a cloud machine with 4 cores: the real API and Postgres, with the phones in a process of their own.

| Open phones | Memory of the API | Processor, one core |
|---|---|---|
| 500 (one restaurant) | 131 MB | 5% |
| 1,000 | 259 MB | 4% |
| 1,500 | 168 MB | 10% |
| 2,000 (four restaurants) | 287 MB | 7% |

- The API alone used 251 MB just after starting, so the phones cost less than the ups and downs of its clean-up.
- A change at a table with 20 phones reached all of them within 11 ms, and nobody else. Freeing the table ended all 20 within 20 ms.
- Phone 2,001 was refused with `429`. It tries again by itself, slower each time.
- Not tried: the small Google server, which is slower, and the way through Cloudflare.

Requests (an estimate, not measured): opening or waking a phone costs about two, one to connect and one to load. Each change costs one for every phone that shows it; changes close together share one. A diner who looks at the phone 5 times during 10 changes makes about 20, so 1,000 diners a day use about 20,000 of the 100,000 free ones, for all restaurants together.
