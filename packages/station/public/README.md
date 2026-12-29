# Printed codes and diner visits

For people without a login. A printed code opens one place in one restaurant, and nothing else.

| Address | Who | What |
|---|---|---|
| `GET /api/public/:code` | Anyone with the code | The restaurant's name and which docks are open to diners |
| `GET /api/public/:code/docks/<id>/...` | Anyone with the code | A dock's public pages, such as a menu. Only reading |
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
- `endVisits(tx, session, { placeId })` when a table is freed. For a party that moved, pass `{ visitIds }`. `openVisitsAt` gives the ones at a place.
- Call `confirmVisit(tx, visit)` first in every transaction that saves something for a diner, or right after `lockSittings` from the dock kit if you take that lock too. The other way round, it and freeing the table can wait for each other. Otherwise an order sent while the table is being freed lands on the next guests.

## Keeping pages for a minute

A public page that answers 200 is sent with `Cache-Control: public, max-age=60`, so a reload costs no request. The code is in the address, so two restaurants never share a kept page. Cookies are removed before the dock's route runs, because the answer must be the same for everyone. A changed menu, a replaced code or a dock turned off can therefore show up to a minute late on a phone that has just looked. Visits and changes are always checked at once.

## Retention and orders

Ended and expired visits are removed after 7 days (`VISIT_RETENTION_DAYS`) by `createVisitCleanup`, running hourly as `flicker_jobs` one restaurant at a time under forced row rules. `flicker_app` has no `DELETE` right on `diner_visits`.

- **No foreign key from orders:** docks must never declare a `FOREIGN KEY` referencing `diner_visits`. When an order or other permanent record is saved, copy what it needs (such as `place_id`, and a plain `visit_id` if useful) so removing old visits never breaks or blocks orders.
- Removal runs in bounded batches (`1,000` rows, up to `10` batches per restaurant per pass) for both active and closed restaurants.
- Active visits (`ended_at IS NULL` and `expires_at > now()`) and visits ended or expired less than 7 days ago are kept.

## Request limits

The aim is that a full restaurant on one Wi-Fi works, while one phone or one leaked code cannot fill the database or shut anyone out.

| Count | Window | Limit | Why |
|---|---|---|---|
| Visit | 1 min | 120 | A phone uses a few. This stops one that has gone wrong |
| Opening pages of one active code | 1 min | 3,000 (1 address: 1,000) | One code at a busy counter |
| Requests from the open visits at one place | 1 min | 3,000 (1 address: 1,000) | Apart from the pages, so that people who only look cannot stop those who are seated |
| New visits opened at one active code | 1 min | 600 (1 address: 200) | 200 people may scan one counter code at once on shared Wi-Fi |
| New visits opened at one active code | 1 hour | 900 (1 address: 300) | Stops one address repeating 200/min every minute |
| New visits opened at one active code | 1 day | 1,500 (1 address: 500) | Caps a leaked code even across many addresses; also checked in Postgres |
| New visits opened across one restaurant | 1 day | 6,000 (1 address: 2,000) | Stops rotating codes or many leaked stickers from filling the database; also checked in Postgres |
| Visit-start attempts from one address | 1 min | 300 | The same people at many tables, or bogus codes |
| Visit-start attempts from one address | 1 day | 5,000 | Stops one address hammering fake or leaked codes all day while leaving Wi-Fi re-scan headroom |
| All diner requests from one address | 1 min | 3,000 | 200 phones sending 15 each. Tills on the same Wi-Fi have counts of their own |

- Open live connections are counted by how many there are, not per minute: 5 for a visit, 500 for a restaurant and 250 of those from one address, 2,000 on the server and 500 of those from one address.
- All per-address shares (`1/3` of each shared limit) are checked before any shared total, so an exhausted address never uses up capacity for other diners. Totals are checked narrowest-to-widest so a capped code never burns the restaurant's daily cap.
- Visit-start limits for a place key on `codeId`, so replacing a leaked code gives that place fresh counts at once. The restaurant daily cap stays keyed on `tenantId`, so rotating codes cannot bypass it.
- The daily caps per code and per restaurant are checked again inside Postgres in `POST /api/visits` so a server restart cannot reset them.
- Re-scanning with an already open valid visit cookie returns that visit without creating a row or spending the per-code/per-restaurant caps.
- Addresses come only from `cf-connecting-ip` (L-132), with IPv6 grouped by `/64`. `x-forwarded-for` is ignored.
- A visit that has ended takes nothing from its place's active-visit count. Replacing a leaked code therefore gets rid of whoever had it.
- Cloudflare counts a `/api/*` request before any of this runs. Protecting the free daily allowance needs Cloudflare-side rules; see `infra/edge/README.md`.

## Live updates

A phone with an open visit connects to `GET /api/visits/:visitId/live` for ids-only updates bound to that visit only. The connection closes immediately when the visit ends. See `packages/station/live/README.md`.
