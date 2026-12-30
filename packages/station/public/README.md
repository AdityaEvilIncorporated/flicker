# Printed codes and diner visits

For people without a login. A printed code opens one place in one restaurant, and nothing else.

| Address | Who | What |
|---|---|---|
| `GET /api/public/:code` | Anyone with the code | The restaurant's name and which docks are open to diners |
| `GET /api/public/:code/docks/<id>/...` | Anyone with the code | A dock's public pages, such as a menu. Only reading |
| `GET /api/public/:code/live` | Anyone with the code | One long answer that says when something on a public page changed |
| `POST /api/visits` with `{ code }` | Anyone with the code | Opens a visit, or carries on with the one this phone has here |
| `GET /api/visits/:visitId` | That phone | Whether the visit is still open. 401 `VISIT_ENDED` means scan again |
| `/api/visits/:visitId/docks/<id>/...` | That phone | A dock's diner routes, such as the cart |

How a dock offers such routes is in `packages/dock-sdk/README.md`.

## Codes

A place is any id that a dock keeps: a table, a room, a counter, a menu. The base does not know its name or whether it exists, so the dock checks that first, and lets only the right roles change codes.

```ts
await codesForPlaces(tx, session, placeIds); // the codes in use, made now where missing
await replaceCode(tx, principal, { placeId, codeId }); // the sticker is in the wrong hands
await retireCode(tx, principal, placeId); // the place is archived
```

- A code is 80 random bits. Unknown, replaced and misspelt codes, and those of a closed restaurant, all get the same 404.
- Replacing a code ends the visits at its place. Phones there scan the new one.
- `codeId` is the code to replace, so a retry does not replace the new code too.
- `Database.findPublicPlace` is the only way from a code to a restaurant. A row rule shows it the row of that code, if it is in use, and no other.

## Visits

A visit is one phone at one place for up to 12 hours. It holds nothing about the diner.

- Open one when the diner does something, not when the page opens. The opening page then costs no visit and can be kept by the phone.
- Each visit has its own cookie, signed by the server, and its id in the address. So two restaurants side by side in one browser never mix.
- `endVisits(tx, session, { placeId })` when a table is freed. For a party that moved, pass `{ visitIds }`. `openVisitsAt` gives the ones at a place, also only those that began before or after a time: when a late record frees a table, those who scanned after it was really freed are the next guests and stay.
- Call `confirmVisit(tx, visit)` first in every transaction that saves something for a diner, or right after `lockSittings` from the dock kit if you take that lock too. The other way round, it and freeing the table can wait for each other. Otherwise an order sent while the table is being freed lands on the next guests.

## Keeping pages for a minute

A public page that answers 200 is sent with `Cache-Control: public, max-age=60`, so a reload costs no request. The code is in the address, so two restaurants never share a kept page. Cookies are removed before the dock's route runs, because the answer must be the same for everyone. A changed menu, a replaced code or a dock turned off can therefore show up to a minute late on a phone that has just looked, unless the page listens for changes and asks with `cache: 'no-cache'`, as the menu does. Visits and changes are always checked at once.

## Retention and orders

Ended and expired visits are removed after 7 days (`VISIT_RETENTION_DAYS`) by `createVisitCleanup`, running hourly as `flicker_jobs` one restaurant at a time under forced row rules. `flicker_app` has no `DELETE` right on `diner_visits`.

- **No foreign key from orders:** docks must never declare a `FOREIGN KEY` referencing `diner_visits`. When an order or other permanent record is saved, copy what it needs (such as `place_id`, and a plain `visit_id` if useful) so removing old visits never breaks or blocks orders.
- Removal runs in bounded batches (`1,000` rows, up to `10` batches per restaurant per pass) for both active and closed restaurants.
- Active visits (`ended_at IS NULL` and `expires_at > now()`) and visits ended or expired less than 7 days ago are kept.

## Request limits

The aim is that a full restaurant on one Wi-Fi works, while one phone or one leaked code cannot fill the database, and one address cannot shut others out.

| Count | Window | Limit | Why |
|---|---|---|---|
| Visit | 1 min | 120 | A phone uses a few. This stops one that has gone wrong |
| Opening pages of one active code | 1 min | 3,000 (1 address: 1,000) | One code at a busy counter |
| Requests from the open visits at one place | 1 min | 3,000 (1 address: 1,000) | Apart from the pages, so that people who only look cannot stop those who are seated |
| New visits with one code | 1 min | 750 (1 address: 250) | 200 people may scan one counter code at once on the same Wi-Fi |
| New visits with one code | 1 hour | 1,500 (1 address: 500) | Stops one address from repeating 250 every minute |
| New visits with one code | 1 day | 3,000 (1 address: 1,000) | A leaked code cannot fill the database, even from many addresses. A busy counter with one code stays below it |
| New visits with all codes in use in one restaurant | 1 day | 9,000 (1 address: 3,000) | The same for several leaked codes |
| Visit-start attempts from one address | 1 min | 300 | The same people at many tables, or bogus codes |
| Visit-start attempts from one address | 1 day | 5,000 | Stops one address hammering fake or leaked codes all day while leaving Wi-Fi re-scan headroom |
| All diner requests from one address | 1 min | 3,000 | 200 phones sending 15 each. Tills on the same Wi-Fi have counts of their own |

- Open live connections are counted by how many there are, not per minute: 5 for a visit, 500 for a restaurant and 250 of those from one address, 2,000 on the server and 500 of those from one address.
- Every address share is checked before any total, so a refused address takes nothing from the others.
- **Someone with many addresses can still use up a code's day.** New phones then cannot open a visit at that place; phones already seated carry on. Replacing the code fixes it at once, for the place and for the restaurant's total: visits of a replaced code no longer count. Only staff can replace codes, so a stranger cannot use this to get more.
- The two daily totals are counted in Postgres, so a restart does not start the day again. The counts per address are in memory and do start again.
- Re-scanning with an already open valid visit cookie returns that visit without creating a row or spending the per-code/per-restaurant caps.
- Addresses come only from `cf-connecting-ip` (L-132), with IPv6 grouped by `/64`. `x-forwarded-for` is ignored.
- A visit that has ended takes nothing from its place's active-visit count. Replacing a leaked code therefore gets rid of whoever had it.
- Cloudflare counts a `/api/*` request before any of this runs. Nothing here protects the free daily requests: see `infra/edge/README.md`.

## Live updates

A phone with an open visit connects to `GET /api/visits/:visitId/live` for ids-only updates bound to that visit only. The connection closes immediately when the visit ends. See `packages/station/live/README.md`.
