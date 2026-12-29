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

## Request limits

Counted per minute. The aim is that a full restaurant on one Wi-Fi works, and that one phone or one leaked code cannot shut anyone out.

| Count | Limit | Why |
|---|---|---|
| Visit | 120 | A phone uses a few. This stops one that has gone wrong |
| Opening pages of one place | 3,000, and 1,000 from one address | One code at a busy counter |
| Requests from the open visits at one place | 3,000, and 1,000 from one address | Apart from the pages, so that people who only look cannot stop those who are seated |
| Visits opened at one place | 750, and 250 from one address | 200 people may scan one counter code at once |
| Visits opened from one address | 300 | The same people at many tables |
| All diner requests from one address | 3,000 | 200 phones sending 15 each. Tills on the same Wi-Fi have counts of their own |

- Open live connections are counted by how many there are, not per minute: 5 for a visit, 500 for a restaurant and 250 of those from one address, 2,000 on the server and 500 of those from one address.
- One address gets at most a third of what a place shares, so a stranger elsewhere cannot use it all up. Someone on the restaurant's own Wi-Fi can still use up that Wi-Fi's share.
- A visit that has ended takes nothing from its place. Replacing a leaked code therefore gets rid of whoever had it.
- Cloudflare has already counted a request before any of this. Protecting its free daily number needs a limit there.

## Live updates

A phone with an open visit connects to `GET /api/visits/:visitId/live` for ids-only updates bound to that visit only. The connection closes immediately when the visit ends. See `packages/station/live/README.md`.
