# Menu (`menu`)

Dock number 1. Table prefix `dk_menu_`. Works alone. When it is off, the menu can be read but not
changed, and other docks get `not_available`.

## Asking it from another dock

`menuCalls` in `packages/schemas/src/docks`: `readMenu`, `priceItems` and `markSoldOut`. Events:
`menu.item.changed`, `menu.item.sold_out`, `menu.item.back` and `menu.category.changed`.

- Save the names, prices and tax that `priceItems` answers. A later change to the menu then never
  touches an order or a bill
- Combos get their own `sold_out` and `back` events when a part runs out or returns
- No event is sent when a timed menu starts or ends. Read the menu again, or price before you save

## Rules

- Parcel or delivery price `null` means the same as dine-in. `channels` says where an item is sold
- Choices have one price in every channel. An item sold by weight cannot have paid choices
- An item in no timed menu is always on. A combo follows its own hours, not those of its parts.
  Archiving a timed menu puts its items back on all day
- An item is out when all its sizes are, or when a choice it requires has nothing left to choose. A
  combo is out while a part is. An item used in a combo cannot be archived, sold by weight or made a
  combo itself
- Sold out: the later tap wins, whichever arrives first, and every mark is kept. A clock running ahead
  counts as now
- Nothing is deleted. Sizes and choices left out of an edit are archived. Only photos that are no
  longer used, combo parts and timed menu entries are really removed
- A changed tax applies to orders priced from then on. Price changes are in the activity log

## Changing it (staff routes under `/api/docks/menu`)

`menu.manage` (owner, manager) changes the menu. `stock.mark` (also waiter and kitchen) marks sold
out. The bodies are in `api/input.ts`.

- `GET /` is everything for the editor, `/now?channel=dine_in` what is on, `/archive` what was archived
- A refusal is `409 { refusal: { reason, ... } }`. An edit carries the `version` that was opened; if
  somebody saved in between, the reason is `changed_by_someone`: load again and show it
- Retry with the same record id. It is saved once
- `POST /sold-out` takes its change id from `X-Record-Id` and sends `markedAt`, the time of the tap

## Screens

`ui/dock.ts` has three: Menu (owner, manager; its pages are what follows `items/` in the address),
Sold out (also waiter and kitchen) and Public menu (owner, manager). The item page holds a `menu.item` slot, where Kitchen can add its
station line.

## Diners

A printed code opens `<order app>/#/d/menu/view/<code>`, which asks
`GET /api/public/<code>/docks/menu` once. That one answer has the restaurant's name, what is on now
with eat-here and takeaway prices, and the WhatsApp number. Phones keep it a minute (HTTP) and a
day (a copy in the browser, shown when the server does not answer). Photos are asked for only when
an item is opened, to spare the free daily requests. Nothing a diner picks is sent to us: the order
goes from their phone to the restaurant's WhatsApp.

A code printed for a table adds `/t/<name>` to the address. The order then has eat-here prices and
names the table. The name is only in the address, so this needs no other feature and nothing is saved.
Takeaway and table orders are switched apart (`whatsappTakeaway`, `whatsappTables`). With QR
ordering on, a table has WhatsApp or the app and never both: QR ordering's
`tableOrdersOnWhatsapp` chooses, and is off unless set. A table's page then asks
`GET /api/public/<code>/docks/qr/place` once, and offers WhatsApp only when told to. QR ordering's
own table codes work either way: with WhatsApp chosen they lead to the page above.

`ui/public/StaffScreen.tsx` is where the owner or a manager prints the code (`POST /public-code`,
`/public-code/replace`), sets the number (the `whatsappNumber` setting, empty means off) and
chooses where orders go.

## Photos

`shrinkPhoto` from `@flicker/dock-menu/client` makes a JPEG of at most 60 KB in the browser. Send it to
`POST /photos`, then put its id in the item. The server checks the content and leaves out location
and comments. A restaurant has 20 MB in all, about 400 photos, kept in Postgres and in the owner's
download. That photo route is for staff. Diners have `/api/public/<code>/docks/menu/photos/<id>`, only
for photos on the menu. `readMenu` still answers the staff address.

## A menu from a file

The file goes to `POST /import/read`, which answers its rows as text and keeps nothing. The screen
matches the columns and checks the rows (`@flicker/menu-import/rows`). The rows then go to `POST /import/preview`, which saves
nothing, then with its `revision` to `POST /import`, which saves all rows or none.

- Rows match by category, item and size, ignoring capitals and spaces. An empty cell changes nothing
- A new item without a diet or tax uses `defaults`, which the person picks. It is never guessed
- `replaced` lists items whose one price goes away because the file gives them sizes. Show it
- An add-on's price changes in every group that has its name. Each is listed in `addons`
- `leftOut` are rows the person skipped, so that their items are not offered for archiving. Items in
  `notInFile` stay unless their ids are sent in `archive`
- At most 1,000 rows and 1 MB

Run the tests with `node tools/dock-matrix-test/run.mjs menu`.
