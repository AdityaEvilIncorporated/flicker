# Printing (`printing`)

Dock number 7. Table prefix `dk_printing_`. Printers, print jobs and how slips look. The Print Helper
comes later.

It asks no other dock. Bills and kitchen slips are given to it with the call `print`
(`packages/schemas/src/docks/printing.ts`). Alone it can set up printers and print a test. When it is
off nothing prints, and old jobs stay readable.

## For the dock that has something to print

Name `printing` in `usesDocks`, and ask in the transaction that saves the bill or the ticket:

```ts
await deps.callDock(c, 'printing', printingCalls, tx).print({ changeId, thingId: billId, content, ... });
```

- Go on whatever it answers. It never waits for a printer. `not_available` means that there is no Printing
- `thingId` (and `partId`, such as the station) names the slip. There is one job for it, whoever asks and
  however often. A device without internet names the same slip, so use an id that the device knows
- Paper once more, or a bill that was voided since: `copy: true`. Only for staff
- `asked: true` when a person pressed Print. The restaurant's `ask` and `never` then do not count.
  It wakes a failed or skipped job, but not one that may have printed: `failed` or `skipped` in the answer
  means ask for a copy
- **What is on it changed** before it came out: `withdraw` it, and it never prints. `printed` in the answer:
  it is out, or may be, so more paper is a copy
- `losesText` in the answer: a printer cannot write all of it. The slip says so, and a person must too
- A diner's order may cause a kitchen slip, never a bill, a copy or anything `asked`
- `readKitchenPrinting`: whether kitchen slips come out of anything here
- `madeOffline: true` when the order came from a device without internet. The job then waits 30 seconds
  for that device to say that it printed already
- With `customerId`, deleting the customer empties the slip. `customer_gone`: ask again without them
- Tests: `fakePrinting` from `@flicker/schemas/testing`

## Rules

- **Choices**: `always`, `ask` or `never`, for bills (`ask` at first) and kitchen slips (`always` at first)
- **A job** is `asking`, `waiting`, `taken`, `printed`, `failed` or `skipped`
- **One device takes it**, for a printer of the job's outlet that is for this kind. After 2 minutes without
  a word it is given back, and after 5 lost devices it is `failed`. `renew` asks for more time
- **What printed never prints again** except as a copy. A late "printed" counts, also after the job was
  given back. `mayHavePrinted`: a device disappeared or its printer never answered, so look at the printer
  first. It stays until the slip is printed, whatever goes wrong later. If a device disappears between
  the paper and its report, the job is given back and a second slip can come out: a printer cannot be asked
- A slip that waited 12 hours is `failed` (`too_old`), so that a new printer does not print last week
- **A copy** is a new job that says "Copy". Who asked is on the job and, for longer, in the activity log
- What is on a slip never changes. The database refuses it
- The kitchen role sees kitchen slips only. A bill needs `payments.collect`
- Jobs go 15 days after they were made, printed or not. That is longer than a device may be offline

- **Read-only** (not paid for): slips that were asked for before still print, and paper that came out
  without internet is still written down. No other slips, copies or changes to printers

## Slips

`slips.ts` runs on the server and on devices. `slipLines` gives the lines, `slipBytes` what a thermal
printer is sent. 80 mm slips are those of `@flicker/money/receipt`, unchanged, with lines added for a
service charge, a tax inside the price, a note, "Copy", "Practice" and "ADDED". That code cuts what does
not fit in its 48 letters. So 58 mm slips, and those that would lose something, have a layout here.

A kitchen slip with a `label`, such as Kitchen's, and one about holding or starting a course have their own
layout too. Dishes that wait for their course are listed apart, under "HOLD COURSE 2 / Do not start yet".

These printers know plain English letters only. A name with others, such as Hindi, is marked
`[NAME NOT PRINTED]` or `[NAME NOT COMPLETE]`, and the slip ends with "This printer cannot write some of the
names above", so that **no dish is left out without a word**. `losesText` tells the screens.

The logo is a black and white PBM picture (P4), at most 384 by 240 dots, its width a multiple of 8. The
device makes it from the owner's picture.

## Routes, under `/api/docks/printing`

The bodies are in `api/input.ts`. A refusal is `409 { refusal: { reason } }`.

| Route | Who | |
| --- | --- | --- |
| `GET /printers`, `/settings`, `/logo` | everyone | |
| `POST /printers`, `PATCH /printers/:id`, `POST /printers/:id/archive`, `PUT /settings`, `PUT /logo` | `docks.manage` | |
| `POST /printers/:id/test` | whoever takes orders or cooks | prints on that printer only |
| `GET /jobs?show=open`, `/jobs/:id` | by kind | on a device, of its own outlet |
| `POST /jobs/:id/print`, `/skip`, `/retry`, `/copy` | by kind | the same. `print` is yes to being asked |
| `POST /jobs/take`, `/jobs/:id/renew`, `/jobs/:id/result` | by kind, on a device | `takeId` is made by the device |

## Without internet

The device prints by itself with `slips.ts` and saves `printing.bill.printed` or
`printing.kitchen.printed` (`offline-bodies.ts`). It holds ids and nothing of what was on the slip. Save it
before the order is sent if you can. The same record tells of a job taken before the internet went, with
its `takeId`. `printed_twice`: saved, and staff should look, because the kitchen may cook it twice.

## Screens

`ui/PrintersScreen.tsx` has the printers, the set-up, the test print, what did not print and recent slips.
`ui/Runner.tsx` is on every page of a device that prints: it takes slips and says what is wrong.

- **How a printer is reached is kept on the device** (`ui/links.ts`), its name and paper on the server. USB and
  Bluetooth print by themselves from Chrome or Edge. Everything else goes through the print window
- **A device prints only while somebody is signed in on it.** After the idle lock slips wait, and the lock
  screen says how many: `GET /api/locked/device/printing/waiting` answers a number and nothing else
- A printer that says it has no paper is given no slip. Many cheap ones say nothing, and then it is sent
- Room for 50 printers in use and 500 with the removed ones

## Not here yet

- A printer for one kitchen station. Every kitchen printer of an outlet gets every kitchen slip
- Slips in Hindi and other scripts, the Print Helper, and trying any of this on a real printer

Run the tests with `node tools/dock-matrix-test/run.mjs printing`.
