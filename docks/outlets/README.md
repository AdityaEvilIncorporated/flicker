# Outlets (`outlets`)

Dock number 14. Several outlets of one restaurant with one menu. It has no tables of its own: the outlets
are in the base, and an outlet's own prices are in Menu.

Works alone: outlets can be added, renamed and closed. Prices need Menu. The comparison needs Billing or
Orders. When it is off, every outlet goes on as it is, and nothing here can be changed.

## How a record belongs to an outlet

This is in the base and works without this dock.

- A table with an `outlet_id` calls `app.keep_to_outlet('<table>')` in its migration. The database then
  shows and takes only rows of the outlet the request is at. `NULL` means the first outlet, so what was
  there before needs no change. `app.own_outlet()` is the default of the column
- The request is at the outlet of the device, or of the person who belongs to one. An owner on their own
  browser says which one with `X-Outlet`. The server checks it
- A dock that reads all outlets at once says `acrossOutlets: true`. Somebody who belongs to one outlet
  still gets that one
- A manager of one outlet does not change what all outlets share: the menu, the list of stock, features.
  `roles.ts` in `packages/station/staff` has the list
- `apps/api/test-cafe/outlets.test.ts` asks every address of every dock as such a manager. It also names
  each table that is not kept to an outlet: add a new one there only if it is shared, or hangs on a row
  that is kept

## What all outlets share

The menu, customers and what they owe, rewards, prepaid credit, punch cards, meal plans, games, follow-ups,
stock items and recipes, and the GST registration. People too, unless "Works at" names an outlet.

A typed paper bill number counts once for the whole restaurant in rewards, punch cards and games. Two
outlets that write their own paper bills with the same numbers on one day will meet that.

## What each outlet has for itself

Tables, orders, bills with their numbers, payments and drawers, shifts, hours, tips, expenses, purchases,
deliveries, events of Catering and the whole Bar with its drinks, because a licence is for one address.

Rules to keep when adding to these:

- A number or an "is it there already" that the database keeps unique for the whole restaurant must not be
  looked for at one outlet only. Give each outlet its own series, as Bar and credit notes have
- A record made without internet belongs to the outlet of the device that made it, whoever brings it
- A link for a guest goes by the code of the outlet that gives it (`codesForPlaces`). What is shared opens
  from every outlet's link

## Rules

- **Closing** needs nothing open there (what the whole restaurant shares, such as prepaid meals, does not
  count: `openAtEveryOutlet`) and no device left, because a device that is offline may still hold
  orders. It looks again after closing, in case a guest ordered in between. Nothing is deleted, and it can
  open again. The last open outlet cannot be closed
- **An own price** counts at that outlet only, in Menu, Orders, QR ordering and Billing, which all ask Menu.
  An order keeps the price it was made with
- **A price for all** is saved with the prices the person saw. If one changed meanwhile, nothing is saved
  and the screen shows how it is now. An outlet's own price goes only if it was ticked
- **The comparison** takes sales from bills with tax, cancelled ones left out. Without Billing it takes them
  from orders. Each outlet is added up on its own

## Addresses, under `/api/docks/outlets`

`outlets.manage` is the owner's. A manager reads, compares and sets the prices of outlets they may work at.

| Address | |
|---|---|
| `GET /`, `POST /`, `PATCH /:id` | the list, add, rename |
| `POST /:id/close`, `POST /:id/reopen` | |
| `GET /compare?fromDay=&toDay=` | sales, orders and bills of each outlet |
| `GET /:id/menu`, `POST /:id/price`, `POST /:id/left-out` | what differs there |
| `GET /prices/:targetId`, `POST /prices` | one price for all |

A refusal is `409 { refusal: { reason, ... } }`.
