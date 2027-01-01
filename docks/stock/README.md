# Stock and recipes (`stock`)

Dock number 10. Table prefix `dk_stock_`. What there is, what runs low, what was bought and what was wasted.

Works alone: purchases, counts and wastage are typed in. With Menu and Orders, an order takes out what its dishes use. Low stock never stops a sale and never marks a dish sold out.

## Rules

- An amount is a whole number of thousandths of a gram, a millilitre or a piece (`rules.ts`), so sums are exact. An item can change from kilograms to grams, and never to litres
- The amount of an item is the sum of its movements. Movements are only ever added. A trigger keeps the sum on the item, so that a list does not add up years
- **A count is the truth of its moment.** The difference is a movement of its own. Whatever is saved later but happened before that count (an older bill, a wastage that waited on a device) is kept with `in_count` and changes nothing, because whoever counted had already seen it. The screen says so
- A purchase of an earlier day counts as the end of that day. A wrong one is taken back with a reason, as of the time at which it came in
- An order line takes its recipe out once it is accepted, and a cancelled line puts back what was really taken. `dk_stock_order_lines` remembers every line that was looked at, so nothing counts twice and a new recipe never reaches back. An order from before Stock was switched on takes out only what is added to it since, and a dish added without internet counts from when it was added. At a counter that takes payment first, an order is accepted when it is paid
- Practice orders and lines typed without the Menu take nothing. What add-ons use is not counted
- A combo uses the recipe of each of its parts, and its own if it has one
- An order line names its variant without an id. After a rename Menu is asked once which one it is
- A cook counts and records wastage and never gets a price from the server. Waiters and cashiers see nothing
- It holds nothing about customers, so deleting one leaves nothing here

## Without internet

Counts and wastage are saved on the device and arrive once, as of the time they were made. The rest needs the server.

## Addresses, under `/api/docks/stock`

`stock.count` is enough for the first three, `stock.manage` is needed for the rest.

| Address | |
|---|---|
| `GET /items`, `GET /items/:id` | the list, and one item with its history and what orders used |
| `POST /counts`, `POST /wasted` | a count, a wastage |
| `GET /wasted?month=` | a month by item and reason, with the cost for managers only |
| `POST /items`, `/items/:id`, `/items/:id/archive` | the list itself |
| `GET /purchases`, `/purchases/:id`, `/suppliers`, `POST /purchases`, `/purchases/:id/take-back` | what was bought |
| `GET /recipes`, `POST /recipes/:id` | what a dish, or one variant of it, uses |
| `POST /file/read`, `POST /file` | rows of an Excel or CSV file, and up to 500 items from it |

## For other docks

`stock.records` (`packages/schemas/src/docks/stock.ts`): `listPurchases`, for who may see reports.
