# Reports (`reports`)

Dock number 13. No tables of its own: it adds up what other docks saved, each time it is asked.

Alone it has nothing to show and says which features it needs. A feature that is switched off still counts
on the days when it was used. When Reports itself is off, its figures stay readable.

## Rules

- Money comes from the bills and credit notes that are saved, never worked out again from prices. Days and
  months are Indian ones
- A credit note counts on the day it was made, also for an older bill. So a day can be below zero
- "Sales" of an item are after its discount and before tax. Without Billing, items and totals come from
  the orders, before discount and tax, and the screen says so
- Practice orders are left out by Orders and Billing, so they are in nothing here
- "These figures may not be complete" shows while a device used on those days has been silent since, for
  more than 15 minutes, or while records from those days wait for a manager
- Only `reports.view` (owner and manager) may read. The Excel download is in the activity log
- At most 366 days at once

## Excel and PDF

Excel has every figure of the screens as numbers, one sheet for each part. At most 5,000 changes of a kind
go in, and the sheet says so if there were more. Text stays text, whatever it starts with.

PDF is the browser's own "Save as PDF" in its print window. The server makes none: a PDF with Hindi in it
needs fonts and a layout engine there, for the same page.

Money of the bar is not in these reports. It is outside GST and in no bill of Billing; see Bar bills.

## Addresses, under `/api/docks/reports`

All need `reports.view` and take `fromDay` and `toDay`, such as `2026-12-28`.

| Address | |
|---|---|
| `GET /summary` | bills, orders, payments, cash drawers |
| `GET /items` | what was sold, and what on the menu was not |
| `GET /hours` | by weekday and hour |
| `GET /taxes` | tax by rate, and how often something was changed |
| `GET /changes/:kind` | each change of a kind, with who and why |
| `POST /excel` | the file |
